# Sơ đồ kiến trúc

Mô tả cách thư viện hoạt động sau khi lõi Rust trở thành engine mặc định: ai làm gì, developer giữ quyền
gì, và đường đi từ React Native tới native. Các sơ đồ được rút ra từ mã nguồn (`src/`, `rust/src/`,
`ios/`, `android/`). Hướng dẫn chuyển đổi: [migration-rust-core.md](migration-rust-core.md). Số đo:
[baseline/rust-only-perf.md](baseline/rust-only-perf.md).

## 1. Hai engine và ai quyết định chọn engine nào

Thư viện chạy một HTTP server trên `127.0.0.1` ngay trong app. Player xin video từ server này, server lấy
từ cache hoặc từ CDN. Từ nay **lõi Rust là mặc định**. Proxy JavaScript chỉ còn sau
`config.legacyJsProxy: true` (đã deprecated, sẽ bị xóa ở phiên bản sau).

```mermaid
flowchart TD
  P["CacheManagerProvider"]
  Q{"Có config?"}
  Q2{"rustPlayback<br/>đặt tường minh?"}
  LG{"config.legacyJsProxy<br/>= true?"}
  CORE["Lõi Rust (mặc định)<br/>configure(config) hoặc configure({})"]
  LEG["Proxy JavaScript (deprecated)<br/>giữ delegate, urlKeyExtractor, onAccess, onEvict"]
  OLD["Hành vi cũ của rustPlayback<br/>(chế độ index, xem README)"]

  P --> Q
  Q -->|"có"| LG
  Q -->|"không"| Q2
  Q2 -->|"không"| CORE
  Q2 -->|"có"| OLD
  LG -->|"không"| CORE
  LG -->|"có"| LEG
```

Config bị từ chối thì **không có server nào chạy và không tự lùi về proxy JavaScript**. `onConfigError`
nhận mã lỗi: `CONFIG_INVALID`, `OPTION_REMOVED`, `CORE_MISSING`, `CORE_INIT_FAILED`, `ENGINE_CONFLICT`.

## 2. Luồng phát video: JavaScript không nằm trên đường dữ liệu

```mermaid
flowchart LR
  subgraph legacy["legacyJsProxy (deprecated)"]
    PL1["Video player"] --> S1["Server native<br/>GCDWebServer / NanoHTTPD"]
    S1 -->|"event từng request"| M1["CacheManager (JS)<br/>parse, tải, lưu cache"]
    M1 -->|"respond"| S1
    M1 --> O1["CDN + file cache"]
  end

  subgraph core["Lõi Rust (mặc định)"]
    PL2["Video player"] --> S2["Rust server<br/>hyper + tokio, 127.0.0.1"]
    S2 --> O2["CDN + file cache"]
    M2["CacheManager (JS)<br/>chỉ điều khiển: configure, poll 500 ms"] -.->|"không chạm vào dữ liệu"| S2
  end
```

Ở đường Rust, HLS và MP4 đều do lõi tải, kiểm tra, ghi và phục vụ. JavaScript chỉ cấu hình, hỏi trạng
thái và trả lời chính sách khi lõi hỏi.

## 3. Khởi động lõi Rust

Server chỉ được tạo khi app vào foreground. Provider gọi `configure`, đợi kết quả, rồi mới start.

```mermaid
flowchart TD
  A["CacheManagerProvider<br/>config hoặc {} (mặc định)"]
  B["cacheManager.configure(config)<br/>kiểm tra: CONFIG_INVALID, OPTION_REMOVED"]
  C["startRustCore() trong src/Libs/rustCore.ts<br/>rustServe(port, cacheFolder, ...)"]
  D["TurboModule CacheVideoHttpProxy<br/>iOS: rncv_core_serve, Android: RustCore.serve"]
  E["rust/src/lib.rs: serve()<br/>một server duy nhất (static Mutex)"]
  F["rust/src/server.rs: Server::listen()<br/>bind 127.0.0.1, secret 128 bit mỗi lần start"]
  G["state = ready, trả port về JS<br/>reverseProxyURL gắn secret vào địa chỉ"]
  R["Thử lại với port khác"]
  X["state = failed<br/>player dùng URL gốc"]
  ERR["onConfigError(error)<br/>không có server, không lùi về JS"]

  A --> B
  B -->|"hợp lệ"| C --> D --> E --> F
  B -->|"bị từ chối"| ERR
  F -->|"thành công"| G
  F -->|"lỗi"| R
  R -->|"còn lượt"| C
  R -->|"hết lượt"| X
```

Lõi không bao giờ gọi JavaScript. JavaScript hỏi lõi mỗi 500 ms (`RUST_POLL_MS` trong
`src/ProxyCacheManager.ts`), nên mọi thứ lõi muốn nói đều đi qua câu trả lời của lần poll đó.

## 4. Developer giữ quyền gì

Lõi Rust nhanh, nhưng chính sách vẫn của developer. Bảng dưới đây nối từng quyền với chỗ cấu hình và
chỗ quan sát.

```mermaid
flowchart LR
  subgraph dev["Developer đặt (CoreConfig)"]
    C1["cache.maxVideos / maxBytes<br/>cache.chooseVictims<br/>cache.protect"]
    C2["keyRules (JSON khai báo)<br/>dropParams, keepParams,<br/>dropHost, keepHost, replacePathPart"]
    C3["prefetch<br/>window, concurrency"]
    C4["logging<br/>level, ringSize,<br/>evictionTimeoutMs, onLog"]
    C5["cache.onAccessBatch<br/>clear.onStart"]
  end

  subgraph core2["Lõi Rust thi hành"]
    K1["Chỉ mục cache + eviction<br/>chạy cả khi JS bận"]
    K2["Sinh cache key"]
    K3["Prefetch cửa sổ trượt"]
    K4["Vòng log + đếm sự kiện mất"]
  end

  subgraph see["Developer quan sát"]
    V1["dump(): từng video trong cache"]
    V2["explainKey(url): key và rule đã tác động"]
    V3["status(): policy, dung lượng, prefetch"]
    V4["onLog: eviction, policy_fallback,<br/>eviction_all_protected"]
  end

  C1 --> K1
  C2 --> K2
  C3 --> K3
  C4 --> K4
  C5 --> K1
  K1 --> V1
  K1 --> V3
  K2 --> V2
  K4 --> V4
```

## 5. Chính sách eviction: lõi hỏi, developer quyết, có thời hạn

Developer vẫn là người chọn video nào bị xóa, nhưng lõi không đợi JavaScript mãi. Nếu JavaScript bận quá
`logging.evictionTimeoutMs` (mặc định 2000 ms), lõi áp dụng chính sách có sẵn của nó và ghi
`policy_fallback`. Nhờ vậy giới hạn dung lượng vẫn giữ khi JavaScript bận.

```mermaid
sequenceDiagram
  participant Core as Lõi Rust
  participant JS as CacheManager (JS)
  participant Dev as chooseVictims của developer

  Note over Core: cache vượt maxVideos / maxBytes
  Core->>Core: lập danh sách ứng viên<br/>(cũ nhất trước), loại video protect, đang dùng
  JS->>Core: poll (mỗi 500 ms)
  Core-->>JS: yêu cầu eviction (id, candidates, protected)
  JS->>Dev: chooseVictims(candidates, request)
  alt trả lời kịp trong evictionTimeoutMs
    Dev-->>JS: danh sách key cần xóa
    JS->>Core: gửi câu trả lời
    Core->>Core: xóa, ghi event "eviction"
  else quá hạn (JS bận)
    Core->>Core: dùng chính sách có sẵn
    Core->>Core: ghi event "policy_fallback"
  end
  Core-->>JS: event có trong lần poll kế tiếp (onLog)
```

Hai điều cần nhớ: video nằm trong `cache.protect` không bao giờ bị xóa (nếu tất cả đều được bảo vệ thì
không xóa gì và log ghi `eviction_all_protected`), và một video vừa đọc, vừa thêm hoặc đang dùng không
bao giờ được đưa vào danh sách ứng viên.

## 6. Cache key: quy tắc khai báo thay cho `urlKeyExtractor`

Lõi Rust không chạy được hàm JavaScript, nên key do quy tắc JSON quyết định. Các quy tắc áp dụng theo
thứ tự viết. `explainKey(url)` cho biết key cuối cùng và rule nào đã đổi nó.

```mermaid
flowchart LR
  U["URL gốc<br/>https://cdn.example.com/v/seg-12.ts?id=7&token=abc"]
  R1["dropParams token<br/>bỏ query token"]
  R2["keepHost cdn.example.com<br/>giữ host"]
  R3["replacePathPart seg-* → seg<br/>thay đoạn đường dẫn"]
  K["Cache key<br/>(chuẩn hóa, an toàn làm tên file)"]
  EX["explainKey(url)<br/>{ key, rule, applied: [...] }"]

  U --> R1 --> R2 --> R3 --> K
  K -.-> EX
```

Mẫu `replacePathPart` chỉ gồm chữ, số, một vài ký hiệu tên file, `?` (một ký tự) và `*` (một đoạn bất kỳ),
tối đa 64 ký tự và khớp từng đoạn đường dẫn một, nên việc so khớp luôn kết thúc. Quy
tắc không áp dụng cho tên mà playlist dạy lõi (một dòng tương đối có query).

## 7. Debug: vòng log trong lõi

```mermaid
flowchart LR
  EV["Sự kiện trong lõi<br/>server, request, download,<br/>eviction, policy_fallback"]
  RING["Vòng log<br/>ringSize 1 đến 10000 (mặc định 256)"]
  LOST["Bộ đếm sự kiện mất<br/>khi vòng đầy giữa hai lần poll"]
  POLL["JS poll mỗi 500 ms"]
  CB["logging.onLog(event)"]
  OS["Log hệ thống<br/>APPLOG {...} (logcat, unified log)"]

  EV --> RING
  RING -->|"đầy"| LOST
  RING --> POLL --> CB
  LOST --> POLL
  EV --> OS
```

Địa chỉ có chữ ký (query có `signature`, `token`, ...) được ẩn khỏi log. Mức log mặc định là `off`.

## 8. Build Rust và cách native nhận ra nó

Việc nhận ra dựa vào file có nằm đúng chỗ lúc build hay không. Gói npm **có chứa** bản build sẵn
(`rust/dist/android/jniLibs`, `rust/dist/android/verifier.jar`, `rust/dist/ios`), nên người dùng không
cần cài Rust.

```mermaid
flowchart TD
  SRC["rust/ (crate rncv_core)<br/>bash scripts/rust/build.sh ios hoặc android"]
  PACK["npm pack<br/>đóng rust/dist vào gói"]

  subgraph ios["iOS"]
    I1["staticlib .a, 3 target<br/>rust/dist/ios/RncvCore.xcframework"]
    I2["pod install: podspec<br/>có file thì thêm vendored_frameworks"]
    I3["Lúc compile CacheVideoHttpProxy.mm<br/>__has_include('rncv_core.h')"]
    I4["Gọi C ABI (rust/src/ios.rs)<br/>rncv_core_serve, _poll, _stop"]
    I1 --> I2 --> I3 --> I4
  end

  subgraph android["Android"]
    A1["cdylib .so, 4 ABI<br/>rust/dist/android/jniLibs<br/>+ verifier.jar"]
    A2["android/build.gradle<br/>jniLibs.srcDir đóng .so vào APK"]
    A3["Lúc chạy: RustCore.kt<br/>System.loadLibrary('rncv_core')"]
    A4["Khớp tên JNI (rust/src/android.rs)<br/>Java_com_cachevideo_RustCore_*"]
    A1 --> A2 --> A3 --> A4
  end

  SRC --> I1
  SRC --> A1
  SRC --> PACK
```

Thiếu lõi Rust trong bản build thì app vẫn build được. Khi đó `configure` bị từ chối với `CORE_MISSING`,
không có server và không lùi về proxy JavaScript. Trên iOS phải chạy `build.sh ios` trước `pod install`.

## 9. Bare React Native và Expo

Cả hai dùng chung autolinking và cùng một mã native. Khác nhau ở chỗ ai khai báo quyền gọi `127.0.0.1`.
Expo Go không chạy được vì thư viện có mã native.

```mermaid
flowchart TD
  subgraph bare["Bare (example/)"]
    B1["Có sẵn ios/ và android/"]
    B2["Sửa tay<br/>Info.plist ATS,<br/>network security config"]
    B1 --> B2
  end

  subgraph expo["Expo (example-expo/)"]
    E1["app.json: plugins<br/>expo prebuild sinh ios/ và android/"]
    E2["app.plugin.js làm hộ<br/>Info.plist ATS,<br/>network security config"]
    E1 --> E2
  end

  L["Autolinking<br/>tìm podspec (iOS) và android/ (Gradle)"]
  G["Codegen đọc codegenConfig<br/>sinh RNCacheVideoHttpProxySpec"]

  B2 --> L
  E2 --> L
  L --> G
```

## 10. JSI và New Architecture

Thư viện không viết JSI bằng tay. Nó khai báo một spec TypeScript, codegen sinh lớp C++/JSI, còn phần viết
tay là ObjC++ và Kotlin. Rust đứng sau lớp đó và không biết gì về React Native.

```mermaid
flowchart TD
  J["JS (Hermes): CacheVideoHttpProxy<br/>src/Libs/httpProxy.ts, src/Libs/rustCore.ts"]

  subgraph newarch["Phần New Architecture"]
    H["JSI: nativeModuleProxy<br/>của React Native"]
    S["C++ TurboModule spec<br/>codegen sinh: ...SpecJSI"]
    H --> S
  end

  N["Module native viết tay<br/>CacheVideoHttpProxy.mm / CacheVideoHttpProxyModule.kt"]
  F["C ABI (iOS) / JNI (Android)"]
  R["Rust core"]

  J --> H
  S --> N --> F --> R
```

| Chỗ khai báo | Vai trò |
|---|---|
| `src/NativeCacheVideoHttpProxy.ts` | spec `TurboModule`, đầu vào của codegen |
| `src/Libs/nativeProxy.ts` | **chỗ duy nhất** lấy module native; không export ra gói. `yarn lint` chạy `scripts/lint/native-seam.mjs` và báo lỗi nếu file ngoài `src/Libs/` (kể cả example) import nó |
| `package.json`, mục `codegenConfig` | tên spec `RNCacheVideoHttpProxySpec` |
| `ios/CacheVideoHttpProxy.mm`, `getTurboModule` | nối module iOS vào lớp JSI |
| `android/.../CacheVideoHttpProxyPackage.kt` | đăng ký `isTurboModule = true` |
| `react-native-cache-video.podspec`, `install_modules_dependencies` | kéo phụ thuộc New Architecture |
| `example/`, `example-expo/` | bật `newArchEnabled` |

## Lưu ý và giới hạn đã biết

- Mọi số đo là của máy ảo (iOS simulator, Android emulator) trên một máy Mac. Chưa đo trên điện thoại
  thật và chưa chạy hệ điều hành cũ nhất được hỗ trợ (iOS 15.1, Android API 24).
- `prefetch.runInBackground` chưa có tác dụng: provider vẫn dừng server khi app xuống nền, dù trạng thái
  app đã được báo cho lõi qua `reportAppState`.
- Seek đầu tiên trên MP4 lớn chưa cache phải chờ tải xong cả file (lõi đệm tới giới hạn file) và chưa
  được đo trên thiết bị. Bộ nhớ khi đọc range của MP4 lớn chưa cache có thể gấp khoảng hai lần dung lượng
  file (đo trên tiến trình Mac, chưa đo trên thiết bị).
- Trên iOS, khi JavaScript bận, tốc độ prefetch của lõi thấp hơn proxy JavaScript trong lần đo (125 so
  với 187,5 segment mỗi giây). Bảng đầy đủ nằm ở [baseline/rust-only-perf.md](baseline/rust-only-perf.md).
- Trong `src/Libs/httpProxy.ts`, ở chế độ bridgeless `global.__turboModuleProxy` không tồn tại, nên mã đi
  nhánh `NativeModules`. Nhánh đó vẫn trỏ tới đúng TurboModule qua `nativeModuleProxy` (đọc từ mã React
  Native 0.81.6, chưa chạy để kiểm chứng).

Chi tiết về Rust core: [rust/README.md](../rust/README.md).
