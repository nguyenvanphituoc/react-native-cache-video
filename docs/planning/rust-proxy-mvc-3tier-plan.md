# Kế hoạch Chuyển đổi Proxy sang Rust hoàn toàn (Rust MVC & Kiến trúc Plugin 3-Tier)

**Trạng thái:** Kế hoạch chính thức mới nhất (Base: `main` v0.8.1 → Đích: v1.0.0)
**Chiến lược build Rust:** Giữ 1 crate duy nhất (`rncv_core`) phân tầng chuẩn MVC trong `rust/src/` để giữ nhẹ pipeline `scripts/rust/build.sh`.

---

## 1. Mục tiêu

Hoàn tất chuyển đổi toàn bộ proxy, lưu trữ, prefetch và bảo mật mạng sang một engine duy nhất bằng Rust:

1. **Một engine duy nhất:** Xoá hoàn toàn JavaScript proxy (`legacyJsProxy`), JavaScript registry/policy/FS/prefetch và hai native HTTP server cũ (`GCDWebServer` trên iOS, `NanoHTTPD` trên Android).
2. **Rust Core chuẩn MVC:** Tổ chức lại `rust/src/` theo 3 lớp một chiều `model/`, `view/`, `controller/` kèm adapter siêu mỏng `ffi/` (giữ nguyên 1 crate `rncv_core`, mỗi file ≤ 300 dòng code theo `scripts/lint/max-lines.mjs`).
3. **Kiến trúc Plugin chuẩn 3-Tier:** Tách cứng 3 tầng **Presentation & Expo Plugin (Tier 1)** → **Control Plane & Bridge Shim (Tier 2)** → **Rust Core MVC Engine (Tier 3)**. Không có bất kỳ byte video nào đi qua JavaScript.
4. **Một đường dẫn origin duy nhất:** Mọi request tải video (playback, prefetch, pre-cache, lookup, remove) đều đi qua Rust core để áp dụng nhất quán `keyRules`, `signingParams`, `origin.headers`, kiểm tra TLS và chặn SSRF/private-host.

### Hiện trạng cần khắc phục ở v0.8.1

| Điểm nghẽn ở v0.8.1 | Hệ quả | Cách xử lý trong v1.0.0 |
|---|---|---|
| `setActiveWindow`, `usePrefetch`, `preCacheFor`, `useAsyncCache` (MP4) còn tải bằng JS | Bỏ qua `origin.headers`, `keyRules` và kiểm tra private-host | Chuyển 100% qua Rust `PrefetchController` & `CacheController` |
| `removeCachedVideo(url)` tính key trong JS | Sai key khi dùng `keyRules`, báo thành công nhưng không xoá file | Đưa `lookup` và `removeUrl` vào Rust `CacheController` |
| `rust/src/download/fetch.rs` giữ toàn bộ `Vec<Bytes>` trong RAM | Tải MP4 600 MiB gây tràn bộ nhớ (~1.2 GiB RAM) | Chuyển sang disk-backed tailing trên `.core.part`, RAM tăng ≤ 64 MiB |
| Index viết lại toàn bộ + duyệt thư mục mỗi lần đăng ký | Độ phức tạp O(N²): 10.000 file mất ~26 giây | Chuyển sang incremental dirty-flush O(1), 10.000 file < 5 giây |
| Tồn tại 3 engine song song (Rust, JS proxy, GCD/NanoHTTPD) + 36 method TurboModule | Nặng binary, bề mặt bảo trì rộng, dễ lệch hành vi giữa 2 nền tảng | Chỉ giữ Rust MVC core; cắt gọn TurboModule còn các hàm điều khiển cốt lõi |

---

## 2. Kiến trúc Plugin 3-Tier

```mermaid
flowchart TB
  subgraph T1["TIER 1 · Presentation & Integration (JS SDK + Expo Config Plugin)"]
    HOOKS["React Hooks<br/>useAsyncCache, usePrefetch"]
    PROV["CacheManagerProvider<br/>CoreConfig, onConfigError"]
    EXPO["Expo Config Plugin<br/>plugin/src/index.ts (ATS &amp; NSC Loopback)"]
  end

  subgraph T2["TIER 2 · Control Plane & Bridge Shim (Zero Data Plane)"]
    MGR["CacheManager Facade<br/>Validation, AppState, Poll 500ms"]
    POL["Policy Host<br/>chooseVictims (deadline), onLog, onAccessBatch"]
    TM["Minimal TurboModule Shim<br/>src/NativeCacheVideoHttpProxy.ts<br/>Obj-C++ (C ABI) · Kotlin (JNI)"]
  end

  subgraph T3["TIER 3 · Rust Core Engine — Chuẩn MVC (Single Crate rncv_core)"]
    FFI["ffi/{ios,android}<br/>Marshal + catch_unwind"]
    CTRL["C · Controllers<br/>ProxyHttp, Server, Cache, Prefetch, Eviction, Policy"]
    MOD["M · Models<br/>DownloadFlight (Disk), CacheIndex O(1),<br/>PrefetchScheduler, Security &amp; KeyRules"]
    VIEW["V · Views<br/>PlaylistView, MediaResponseView (206),<br/>BridgeJsonView, AppLogView (Redact)"]
  end

  PLAYER["Video Player<br/>AVPlayer / ExoPlayer"]
  DISK[("Local Cache Disk<br/>rncv-core-index.json")]
  CDN(["CDN / Origin"])

  HOOKS --> MGR
  PROV --> MGR
  MGR --> POL
  MGR --> TM
  TM -. "Control (C ABI / JNI)" .-> FFI --> CTRL
  CTRL --> MOD --> VIEW
  VIEW -. "DTO JSON" .-> FFI
  HOOKS -. "URL (127.0.0.1 / file://)" .-> PLAYER
  PLAYER <==> |"Video Bytes (127.0.0.1 + 128-bit secret)"| CTRL
  VIEW ==> |"HTTP 200 / 206 / .m3u8"| PLAYER
  MOD <==> DISK
  MOD <==> CDN
```

### Quy tắc ranh giới 3-Tier (Bắt buộc)

| Tầng | Phạm vi file | Được phép | Cấm tuyệt đối | Cơ chế kiểm tra |
|---|---|---|---|---|
| **Tier 1** | `src/index.tsx`, `src/Hooks/`, `plugin/src/index.ts` | Gọi `CacheManager` (Tier 2), định nghĩa `CoreConfig`, sinh cấu hình ATS/NSC | Import `NativeCacheVideoHttpProxy`, thao tác FS, tự tạo URL proxy hoặc tải mạng | `scripts/lint/native-seam.mjs` + ESLint |
| **Tier 2** | `src/Libs/rustCore/`, `src/NativeCacheVideoHttpProxy.ts`, `ios/`, `android/` | Gọi Rust Controllers qua C ABI / JNI, quản lý vòng đời `AppState`, bơm poll 500ms | Tự giữ registry cache, tải file trong JS, chạy GCDWebServer / NanoHTTPD | Contract test + `scripts/lint/max-lines.mjs` |
| **Tier 3** | `rust/src/{model,view,controller,ffi}` | Socket loopback, đọc/ghi ổ đĩa, TLS verifier + CRL, gọi CDN origin | Phụ thuộc React Native/JSI; gọi ngược đồng bộ lên JS thread | Cargo build + `cargo test` |

---

## 3. Thiết kế Rust Core theo chuẩn MVC (Single Crate `rncv_core`)

Giữ 1 crate duy nhất tại [rust/Cargo.toml](../../rust/Cargo.toml) (`opt-level = "z"`, `lto = true`, `codegen-units = 1`, `panic = "unwind"`, `strip = true`) để không thay đổi toolchain hay pipeline build XCFramework/JNI của `scripts/rust/build.sh`.

```text
rust/src/
├── lib.rs                      # Khai báo module & hằng số mã lỗi gốc
├── model/                      # M — Domain State, Business Rules & I/O Engines
│   ├── mod.rs
│   ├── error.rs                #   enum ModelError thuần (không chứa HTTP/FFI types)
│   ├── download/               #   Single-flight disk-backed tailing, RangeSpec, .core.part, totals
│   ├── index/                  #   CacheIndex, CacheEntry, incremental O(1) flush, EvictionFSM, 0.8.1 migrator
│   ├── prefetch/               #   SlidingWindow diff, segmentCount, PlayerPriorityGate, cancel token
│   ├── policy/                 #   KeyRules, CacheKey, signingParams, OriginHeaderRules, PrivateHostAllowlist
│   ├── origin/                 #   OriginClient (reqwest + rustls-platform-verifier + Android CRL + hop guard)
│   └── log_ring.rs             #   Ring buffer sự kiện + bộ đếm lost
├── view/                       # V — Pure Presenters & Serializers (Read-only, zero side-effect)
│   ├── mod.rs
│   ├── http/
│   │   ├── playlist.rs         #   PlaylistView: rewrite master/media .m3u8 → 127.0.0.1 + secret
│   │   └── media.rs            #   MediaResponseView: dựng HTTP 200 / 206 / 416 / 403 / 502 + Content-Range
│   ├── dto/
│   │   ├── poll.rs             #   PollView: busy, evictionRequest, accessBatch, log ring, reports
│   │   ├── cache.rs            #   LookupView, IndexStatusView, IndexDumpView, ExplainKeyView
│   │   └── error.rs            #   ErrorView: mã lỗi thống nhất + JSON envelope
│   └── app_log.rs              #   AppLogView: APPLOG {...} cho logcat/OSLog + ẩn chữ ký query
├── controller/                 # C — Request Routers, Input Validators & Orchestrators
│   ├── mod.rs
│   ├── http/
│   │   ├── accept.rs           #   Listener 127.0.0.1, giới hạn 64 kết nối, header limit
│   │   ├── guard.rs            #   ProxyAuthGuard: xác thực 128-bit __rncv_secret
│   │   ├── playlist.rs         #   PlaylistController: nhận GET .m3u8 → Model → PlaylistView
│   │   └── media.rs            #   MediaStreamController: nhận GET segment/MP4 + Range → Model → MediaResponseView
│   └── bridge/
│       ├── server.rs           #   ServerController: serve, stop, secret, poll
│       ├── cache.rs            #   CacheController: lookup, remove_url, clear, status, dump, explain_key
│       ├── prefetch.rs         #   PrefetchController: configure, set_window, add, app_state, status
│       ├── eviction.rs         #   EvictionController: start, stop, protect, reply
│       └── policy.rs           #   PolicyController: key_rules, origin_headers, allow_private_hosts, log_configure
└── ffi/                        # Adapter mỏng nhất có thể: marshal pointer/JString + catch_unwind
    ├── ios.rs                  #   C ABI extern "C" (theo rust/include/rncv_core.h)
    └── android/                #   JNI extern "system" (Java_com_cachevideo_RustCore_*)
```

### Quy tắc phụ thuộc nội bộ MVC

```mermaid
flowchart LR
  HTTP["HTTP Transport<br/>hyper + tokio"] --> C["Controller<br/>Validate · Route · Orchestrate"]
  FFI["FFI Adapter<br/>C ABI / JNI + catch_unwind"] --> C
  C --> M["Model<br/>Domain State · Disk · Origin"]
  C --> V["View<br/>Pure HTTP &amp; JSON Renderers"]
  M -. "Domain Snapshot / ModelError" .-> V
```

- **Model (`model/`):** Không bao giờ import `controller`, `view`, `hyper::Response`, `jni`, hay `std::ffi::c_char`. Mọi quy tắc nghiệp vụ có thể unit-test trực tiếp không cần mở port hay FFI.
- **View (`view/`):** Hàm thuần nhận dữ liệu từ `model` và trả về `hyper::Response` hoặc JSON DTO; không mutate index, không ghi file, không tạo request mạng.
- **Controller (`controller/`):** Kiểm tra tham số đầu vào, gọi `model`, đưa kết quả qua `view`; không xử lý con trỏ C hay `JNIEnv`.
- **Giới hạn kích thước file:** Mọi file mới hoặc được refactor trong `rust/src/` và `src/` phải đạt **≤ 300 dòng** theo `scripts/lint/max-lines.mjs`.

---

## 4. Các Flow Diagram cốt lõi

### 4.1. Vòng đời Server

```mermaid
stateDiagram-v2
  [*] --> idle
  idle --> starting: CoreConfig hợp lệ &amp; app foreground
  idle --> refused: CoreConfig bị từ chối (onConfigError)
  refused --> starting: CoreConfig được sửa lại
  starting --> ready: Bind 127.0.0.1 + tạo 128-bit secret + mở index
  starting --> starting: Port bận (thử lại tối đa 3 lần)
  starting --> failed: Thiếu core (CORE_MISSING) hoặc hết lượt thử
  ready --> idle: App background hoặc unmount
  ready --> failed: Core dừng bất thường
  failed --> starting: App quay lại foreground
```

### 4.2. Phát HLS & MP4 (Disk-Backed Streaming)

```mermaid
flowchart TD
  A["Tier 1: useAsyncCache(url)"] --> B{"Server ready<br/>trong &le; 2s?"}
  B -->|"Không"| O1["Phát từ Origin + 1 cảnh báo"]
  B -->|"Có"| C{"Định dạng URL"}
  C -->|"HLS (.m3u8)"| H["Trả URL 127.0.0.1 + secret"]
  H --> HC["C: PlaylistController / MediaStreamController"]
  HC --> HM["M: Single-Flight ghi thẳng .core.part<br/>atomic written_bytes (RAM &le; 64 MiB)"]
  HM --> HV["V: PlaylistView / MediaResponseView (200/206/416)"]
  C -->|"mp4, m4v, mov"| L["C: CacheController::lookup(url)"]
  L --> LV["V: LookupView { key, cached, path?, bytes? }"]
  LV --> M{"File hoàn chỉnh?"}
  M -->|"Có"| F["Phát file:// + ghi nhận access trong Model"]
  M -->|"Không"| O2["Phát từ Origin + PrefetchController::add(url)"]
  O2 --> HM
  C -->|"Khác"| U["Phát từ Origin (UNSUPPORTED_URL)"]
```

### 4.3. Prefetch cửa sổ trượt (Sliding Window & Player-Priority Yield)

```mermaid
flowchart TD
  A["Tier 1: Visible item thay đổi"] --> B["Tier 2: Sắp xếp gần → xa"]
  B --> C["C: PrefetchController::set_window(items, segmentCount)"]
  C --> D{"M: So sánh với cửa sổ trước"}
  D -->|"Rời khỏi cửa sổ"| X["Huỷ task + xoá .part<br/>(trừ khi Player đang đọc)"]
  D -->|"Vào mới / Ở lại"| G{"M: Có Player đang tải live?"}
  G -->|"Có"| W["Nhường băng thông (Wait)"] --> G
  G -->|"Không"| N["Tải file tiếp theo:<br/>Playlist → Map → N segments đầu / MP4"]
  N --> R["M: Đăng ký nguyên tử vào CacheIndex theo đúng owner"]
  R --> E{"Còn file?"}
  E -->|"Có"| G
  E -->|"Không"| Z["V: Ghi sự kiện vào LogRing"]
```

### 4.4. Eviction với Deadline (Core không bao giờ bị treo theo JS)

```mermaid
sequenceDiagram
  participant M as Tier 3 · Model (Index)
  participant C as Tier 3 · Controller/View
  participant JS as Tier 2 · CacheManager (JS)
  participant APP as Tier 1 · App chooseVictims

  Note over M: Cache vượt maxVideos hoặc maxBytes
  JS->>C: poll() mỗi 500ms
  C-->>JS: PollView { evictionRequest (id, candidates, protected) }
  JS->>APP: chooseVictims(candidates, request)
  alt Trả lời trong hạn evictionTimeoutMs (mặc định 2000ms)
    APP-->>JS: Danh sách key cần xoá
    JS->>C: EvictionController::reply(id, keys)
    C->>M: Xoá trọn gói video (bỏ qua key đang phát/protect)
  else Quá hạn (JS bận / bị chặn)
    M->>M: Chạy Built-in LFU Policy + ghi log policy_fallback
  end
```

---

## 5. Hợp đồng API Công khai & Native Bridge (v1.0.0)

### 5.1. Public Config (Tier 1)

```ts
type CoreConfig = {
  cache?: {
    maxVideos?: number;
    maxBytes?: number;
    chooseVictims?: ChooseVictimsFn;
    onAccessBatch?: (batch: AccessBatchItem[]) => void;
    protect?: string[];
  };
  prefetch?: {
    window?: number;
    concurrency?: number;
    segmentCount?: number; // mặc định 3
  };
  keyRules?: CoreKeyRule[];
  signingParams?: string[]; // thay thế setDefaultCacheKeyPolicy({ denylistParams })
  origin?: {
    headers?: OriginHeaderRule[];
    allowPrivateHosts?: string[]; // exact-host allowlist, kiểm tra lại ở mọi redirect
  };
  logging?: {
    level?: 'off' | 'error' | 'warn' | 'info' | 'debug';
    ringSize?: number;
    evictionTimeoutMs?: number;
    onLog?: (event: CoreLogEvent) => void;
  };
  clear?: { onStart?: boolean };
};
```

**Thay đổi so với v0.8.1:**
- **Từ chối rõ ràng (`OPTION_REMOVED` qua `onConfigError`):** props `cachePolicy`, `rustPlayback`, `devMode`; option `config.legacyJsProxy` và các option chỉ dành cho JS proxy.
- **Gỡ khỏi public exports:** `FreePolicy`, `LFUPolicy`, `LFUSizePolicy`, `MemoryCacheProvider`, `PreCacheProvider`, `BridgeServer`, `SimpleSessionProvider`, `FileSystemManager`, `setDefaultCacheKeyPolicy`, `keyFor`, `filePathFor`, `getCachedFile` (đồng bộ).
- **Giữ nguyên tên, đổi thực thi sang Rust:** `usePrefetch`, `useAsyncCache`, `setActiveWindow`, `preCacheFor`, `preCacheForList`, `getCachedFileAsync`, `removeCachedVideo`, `clearCache`, `dump`, `status`, `explainKey`.
- **Thêm mới:** `lookup(url)` trả `{ key, cached, path?, bytes? }`.
- **Định dạng hỗ trợ:** HLS (`.m3u8`), `.mp4`, `.m4v`, `.mov` (dừng cache `.webm`, `.avi`, `.wmv`).
- **Hành vi khi thiếu Provider:** Không cache, trả thẳng URL origin kèm 1 cảnh báo `PROVIDER_MISSING`.

### 5.2. Thay đổi TurboModule & FFI (Tier 2 ⇄ Tier 3)

- **Thêm 5 hàm mới:** `rustLookup`, `rustRemoveUrl`, `rustPrefetchWindow`, `rustPrefetchAdd`, `rustAllowPrivateHosts`.
- **Xoá 18 hàm legacy (sau khi xác minh hết caller ở P7):** `start`, `stop`, `respond`, `downloadToFile`, `cancelDownload`, toàn bộ `fs*` (chỉ giữ `fsDirs`), `rustStart`, `rustCancel`, `rustSaveTotals`, `rustIndexRegister`, `rustIndexMark`, `rustIndexRelease`.

---

## 6. Lộ trình Triển khai theo PR Độc lập (Nhánh `release/1.0`)

```mermaid
flowchart LR
  P0["P0 Baseline &amp; CI"] --> P1["P1 Refactor Rust MVC"]
  P1 --> P2["P2 Disk Streaming &amp; Index O(1)"]
  P2 --> P3["P3 Prefetch, Lookup, .mov, Security"]
  P3 --> P4["P4 Tier-2 Bridge &amp; Hooks"]
  P4 --> P5["P5 Tier-1 Public API &amp; Expo Plugin"]
  P5 --> P6["P6 Xoá JS Proxy Engine"]
  P6 --> P7["P7 Xoá Native Legacy Servers"]
  P7 --> P8["P8 Examples, Scripts, Docs"]
  P8 --> P9["P9 Release Gate (12 Cells)"]
  P9 --> REL(["v1.0.0"])
```

| PR | Nội dung thực hiện | Khu vực chính | Điều kiện hoàn tất |
|---|---|---|---|
| **P0** | Chốt benchmark cuối JS vs Rust; thêm CI macOS chạy `cargo test` và `cargo fmt --check`; lưu fixture cache 0.8.1 | `.github/workflows/ci.yml`, `docs/baseline/` | CI fail khi phá test và pass khi sửa; fixture 0.8.1 đã lưu |
| **P1** | Tái cấu trúc `rust/src/` thành `model/`, `view/`, `controller/`, `ffi/` (giữ nguyên hành vi, không đổi logic) | `rust/src/**` | Toàn bộ 41 tests trong `rust/tests/` xanh 100%; `max-lines.mjs` pass |
| **P2** | Disk-backed tailing trong `model/download` (Range 206/416, fallback ring khi đầy đĩa); incremental flush O(1) trong `model/index` | `rust/src/model/{download,index}`, `rust/src/view/http/media.rs` | Nhóm test `T-DL-*` pass; RAM tải 600 MiB MP4 ≤ 64 MiB; 10k files < 5s |
| **P3** | `segmentCount`, window diff + cancel, player-yield; `lookup`, `removeUrl`, `.mov`, `signingParams`, `allowPrivateHosts` (re-check mỗi redirect) | `rust/src/{model,controller,view}` | Nhóm test `T-PF-*`, `T-KEY-*`, `T-SEC-*` pass |
| **P4** | Expose 5 method mới trên iOS/Android TurboModule; chuyển toàn bộ hooks & prefetch/preCache/lookup/remove sang Rust; `useAsyncCache` chờ ready ≤ 2s | `src/Hooks/`, `src/Libs/rustCore/`, `ios/`, `android/` | `T-JS-01..06` pass; xác nhận `downloadToFile` không bao giờ bị gọi |
| **P5** | Chốt `CoreConfig`, từ chối props/options cũ bằng `OPTION_REMOVED`; bỏ singleton lúc import; rà soát Expo config plugin & API report | `src/index.tsx`, `plugin/src/index.ts`, `src/Libs/rustCore/` | `T-API-*` pass; `native-seam.mjs` pass |
| **P6** | Xoá JS proxy, JS registry, policies, session, FS, JS prefetch và bộ test cũ; giữ bộ migrate cache 0.8.1 trong Rust | `src/CacheManagerParts/`, `src/Provider/`, `src/Libs/` | Bảng ánh xạ mọi test bị xoá sang test thay thế; Jest & typecheck xanh |
| **P7** | Xoá `GCDWebServer`, `NanoHTTPD`, `DownloadTransport`, `FileSystemOps`, 18 method TurboModule/FFI cũ | `ios/`, `android/`, `src/NativeCacheVideoHttpProxy.ts`, `rust/include/rncv_core.h` | 4 bản Release build xanh; `T-PKG-02` pass |
| **P8** | Cập nhật `example/`, `example-expo/`, bỏ nhánh `js` trong scripts, cập nhật README, Architecture (3-Tier + MVC), Migration Guide, Changelog | `example*/`, `scripts/`, `docs/`, `README.md` | `yarn lint` (bao gồm `doc-links.mjs`) xanh; build app mới chỉ theo README |
| **P9** | Chạy Release Candidate gate trên file `.tgz` đóng gói (không thêm feature mới) | — | Toàn bộ mục ở Phần 7 và Phần 8 đều đạt |

---

## 7. Kế hoạch Kiểm thử & Hiệu năng

Nguyên tắc: mỗi test case được viết trước, thấy fail trước khi cài đặt, rồi mới làm pass; không làm yếu assertion để vượt qua kiểm tra.

### 7.1. Bộ test Rust (`cargo test`, local test origin ghi log mọi request)

| Nhóm | Kịch bản bắt buộc |
|---|---|
| **T-MVC** | Kiểm tra ranh giới MVC: `model` test độc lập không cần socket/FFI; `view` pure projection không thay đổi state; `ffi` không panic unwind khi nhận null/UTF-8 hỏng |
| **T-DL-01..05** | Single-flight (0/1/2 readers tải 1 lần, RAM dưới ngưỡng); slow reader theo kịp fast writer; Range 206/416 đang tải; origin đứt kết nối / sai length / đầy đĩa / bị kill không để lại file lỗi hay `.part` sau khởi động lại; từ chối HTML/4xx cho MP4 |
| **T-PF-01..08** | `segmentCount` = 0, 3, 50; master playlist chỉ tải variant đầu + N segments; đổi cửa sổ huỷ video rời đi & giữ video đang phát; nhường băng thông khi player đang tải; `prefetchAdd` kết hợp cửa sổ; evict video B không ảnh hưởng video A; stop server giữa chừng không crash |
| **T-KEY-01..03** | Mọi `keyRules` + URL ký lại cho kết quả nhất quán trên `lookup`, `removeUrl`, prefetch, playback, `explainKey`; `removeUrl` với video đã cache/chưa cache/đang tải; migrate đúng cache 0.8.1 (core index, JS registry, loose files) |
| **T-SEC-01..03** | Thiếu/sai/trùng `__rncv_secret` → 403; chặn private IP (trực tiếp, qua DNS, qua redirect) trừ exact host trong `allowPrivateHosts`; redirect sang host khác hoặc downgrade `http` không rò rỉ `origin.headers` |

Giữ nguyên toàn bộ **41 file integration test hiện có** trong `rust/tests/` làm tập hồi quy.

### 7.2. Bộ test JavaScript & Native Fuzz

- **T-JS-01..06:** Hooks/prefetch không bao giờ gọi JS download; sắp xếp cửa sổ ở biên/trùng URL; `useAsyncCache` đủ trạng thái (cached, uncached, HLS, unsupported, not-ready, late-ready, đổi URL/unmount khi chờ); background/foreground đổi port & secret; re-render provider với inline `config` giống nhau không gửi lại; `CORE_MISSING` & refused config fallback về origin kèm lý do rõ ràng.
- **T-API-01..03:** Từ chối đủ prop/option cũ bằng `OPTION_REMOVED`; public exports khớp API report & không gọi native lúc import; fuzz `null`/sai kiểu/thiếu tham số qua `rust-bad-values.sh` không crash trên cả 2 nền tảng.
- **T-PKG-01..03:** `pack-check.sh` + `consumer-check.sh all`; gói `.tgz` không còn `GCDWebServer`, `nanohttpd`, `downloadToFile`, `httpServerResponseReceived`; publish workflow `dry_run` thành công.

### 7.3. Ngưỡng Hiệu năng (Release build, 3 lần chạy, cùng thiết bị)

| Chỉ số | Mục tiêu bắt buộc |
|---|---|
| Mức tăng RAM khi tải MP4 600 MiB | **≤ 64 MiB** |
| Số request khi prefetch | Khớp chính xác `T-PF-01` & `T-PF-02` |
| Time to First Byte (JS idle) | Không chậm hơn core v0.8.1 quá độ lệch chuẩn |
| Player stall khi cuộn danh sách có prefetch | Không cao hơn khi tắt prefetch |
| Mở index & `clearCache` với 10.000 file | **< 5 giây** mỗi thao tác |

### 7.4. Ma trận Thiết bị Release (12 Cells trên gói `.tgz`)

Chạy đủ 11 kịch bản **E1–E11** (HLS play/seek 30s, offline relaunch, MP4 origin→file, fast scroll cancel, background 60s→foreground, mất mạng/có lại, kill giữa download, eviction có/không `chooseVictims` khi JS bận, signed URL + `keyRules` + `origin.headers`, nâng cấp từ 0.8.1, log sạch không crash) trên cả `example/` và `example-expo/` ở 6 môi trường:
- iOS mới nhất (Simulator), iPhone thật, iOS 15.1 (hoặc nâng min iOS nếu thiết bị không còn hỗ trợ).
- Android mới nhất (Emulator), điện thoại Android thật, Android API 24 (hoặc nâng min SDK).

---

## 8. Cổng Phát hành (Release Gate) & Rủi ro

### Release Gate
- [ ] P0 → P8 đã merge; `yarn lint`, `yarn typecheck`, `yarn test`, `cargo test` và 4 bản Release build đều xanh trên cùng một commit.
- [ ] Đạt toàn bộ mục kiểm thử 7.1, 7.2, 7.3.
- [ ] Toàn bộ 12 cells của 7.4 đạt (hoặc đã thống nhất nâng min OS trong podspec, Gradle, README và Changelog).
- [ ] Hướng dẫn nâng cấp từ 0.8.1 → 1.0.0 đã được kiểm chứng thực tế trên app mẫu.
- [ ] File `.tgz` kiểm thử ở P9 trùng khớp SHA với bản publish npm.

### Rủi ro chính & Giảm thiểu
- **P2 sửa trực tiếp đường tải chung (cả HLS & MP4):** tách riêng PR P2 và chạy toàn bộ `cargo test` + E1–E3 trước khi sang P3.
- **Không còn đường fallback về JS proxy trong v1.0:** giữ nguyên bản `0.8.1` ổn định trên npm và ghi rõ cách pin phiên bản trong Migration Guide.
- **Xoá test cũ ở P6 làm thất lạc hành vi:** bắt buộc đính kèm bảng đối chiếu từng file test bị xoá với test thay thế tương ứng trong Rust/JS.
- **Thiếu thiết bị vật lý Android / iOS 15.1:** xác nhận thiết bị test sớm từ P0 hoặc chốt chính sách nâng min OS trước P8.

---

## 9. Ngoài phạm vi v1.0.0

Seek xa tức thì trên MP4 lớn chưa tải xong qua proxy, prefetch audio rendition tách biệt trong master playlist, tải nền khi app đang ở background, mã hoá file cache trên ổ đĩa.
