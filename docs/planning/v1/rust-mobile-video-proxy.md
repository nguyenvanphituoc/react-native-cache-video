---
id: "2026-12-06-rust-mobile-video-proxy"
title: "Rust proxy server trên iOS và Android — thay server của react-native-cache-video"
date: 2026-12-06
type: knowledge
status: accepted
tags:
  - rust
  - react-native
  - ios
  - android
  - hls
  - video-cache
  - turbomodule
related:
  - "[[rust-overview]]"
  - "[[react-ecosystem]]"
  - "[[ios-swift-development]]"
---

# Rust proxy server trên iOS và Android — thay server của react-native-cache-video

> Nghiên cứu ngày 2026-12-06 cho repo [nguyenvanphituoc/react-native-cache-video](https://github.com/nguyenvanphituoc/react-native-cache-video) (bản 0.5.1, commit `b0067d0`, 2026-08-22).
> Nguồn được tách thành ba nhóm ở mục 9: **(R)** đã đọc trong mã nguồn repo, **(W)** tra trên web, **(K)** kiến thức sẵn có, chưa kiểm chứng.

> **Quyết định (2026-12-07): chọn Rust làm lõi chung lâu dài** cho proxy cache trên cả iOS và Android. Các phương án khác đã cân nhắc và lý do không chọn: Phụ lục A. Vai trò và giới hạn của TurboModule trong thiết kế: Phụ lục B.

---

## 1. Kết luận ngắn

- Server hiện tại chỉ là **vỏ HTTP**: mọi request được đẩy sang JavaScript; JavaScript tải origin, ghi cache, sửa playlist HLS, rồi trả **toàn bộ body dạng base64** về native qua `respond()`. **(R)**
- Vì vậy chỉ thay NanoHTTPD/GCDWebServer bằng Rust mà giữ nguyên cách `respond()` thì **gần như không được gì**: cái tốn kém là vòng base64 qua bridge, không phải bản thân server.
- Rust chỉ đáng làm khi **chuyển cả "data plane" sang Rust**: Rust nhận request, đọc cache từ đĩa, tải origin dạng stream, vừa ghi đĩa vừa trả cho player, sửa playlist, xử lý Range/206. JavaScript giữ vai trò **control plane** (bật/tắt, chính sách cache, sự kiện).
- Lợi ích chính: một mã nguồn cho cả hai nền tảng, bộ nhớ ổn định (không giữ cả segment trong JS heap), độ trễ thấp hơn, sửa được các lỗi thiết kế ở mục 3.
- **Đã chọn Rust** làm lõi chung lâu dài (Phụ lục A). Làm theo **giai đoạn** (mục 8), tích hợp bằng TurboModule mỏng gọi Rust qua C ABI/JNI, giữ nguyên public API của thư viện.
- Giai đoạn 0 (sửa nhanh bằng Kotlin/ObjC, không cần Rust) vẫn làm trước, vì lỗi lắng nghe trên mọi giao diện mạng là lỗi bảo mật cần đóng ngay.

### 1.1 Rust có chạy được trên cả iOS và Android không?

Có.

- Rust hỗ trợ sẵn các target `aarch64-apple-ios`, `aarch64-apple-ios-sim` (iOS) và `aarch64-linux-android`, `armv7-linux-androideabi`, `x86_64-linux-android` (Android). **(K)**
- Nhiều app lớn đã dùng lõi Rust trên điện thoại: Firefox (Android và iOS), Signal (libsignal), Bitwarden, Matrix/Element (matrix-rust-sdk). **(K)**
- Mô hình "proxy localhost viết bằng Rust trong app" đã có người làm: `xue_hua_video_cache` cho Flutter (mục 7). **(W)**
- Đóng gói: Android dùng `cargo-ndk` build ra `.so`; iOS build ra `.xcframework`. Kotlin và ObjC++ gọi vào bình thường.

### 1.2 Tốc độ có tăng đáng kể không?

Có, nhưng lý do **không phải** "Rust nhanh hơn Kotlin/ObjC". Phần lớn thời gian là chờ mạng, ngôn ngữ nào cũng như nhau. Chỗ chậm nằm ở thiết kế hiện tại: mọi byte phải đi vòng qua JavaScript.

| Tình huống | Hiện tại | Khi Rust xử lý trực tiếp |
|---|---|---|
| Cache miss | Player chờ **tải xong cả segment**, ghi đĩa, đọc lại thành base64, qua bridge, rồi mới nhận byte đầu tiên | Vừa tải vừa trả cho player; byte đầu tiên đến gần như cùng lúc với origin |
| Cache hit | Đọc cả file vào JavaScript, chuỗi base64 lớn hơn ~33 %, chép qua bridge, giải mã ở native | Đọc đĩa và gửi thẳng theo từng khối, không qua JavaScript |
| JavaScript đang bận (cuộn danh sách, render) | Request phải chờ JavaScript rảnh | Không ảnh hưởng, Rust chạy trên thread riêng |
| Bộ nhớ | Mỗi segment nằm trọn trong bộ nhớ JavaScript, kèm vài bản sao | Bộ đệm nhỏ, cố định |

Ví dụ ước lượng, **chưa đo**: segment 4 MB trên mạng 20 Mbps.

- Hiện tại: player chờ khoảng 1,6 giây tải xong, cộng thời gian xử lý base64, mới thấy byte đầu tiên.
- Khi stream: thời gian chờ chỉ còn bằng độ trễ của origin, thường vài trăm mili giây.
- Cache hit trên máy Android tầm trung: vòng base64 qua JavaScript có thể tốn hàng chục đến hàng trăm mili giây; đọc thẳng từ đĩa chỉ vài mili giây.

Người dùng sẽ thấy video bắt đầu nhanh hơn, tua mượt hơn, và cuộn danh sách video ít giật hơn.

**Lưu ý:** viết lại phần xử lý này bằng Kotlin + Swift (không qua JavaScript) cũng nhanh gần như vậy. Rust không thắng nhờ tốc độ thuần. Lợi thế của Rust:

- Một mã nguồn cho hai nền tảng, hành vi giống nhau.
- An toàn bộ nhớ và an toàn đa luồng: lỗi data race như ở `Server.kt` bị trình biên dịch chặn.
- Dùng lại được cho Flutter hoặc desktop sau này.

Đổi lại: thêm công dựng hệ thống build, binary nặng thêm (chưa đo), đội ngũ cần biết Rust. Số liệu thật lấy từ giai đoạn Spike (mục 8).

---

## 2. Kiến trúc hiện tại (R)

```mermaid
sequenceDiagram
    participant P as Player (AVPlayer / ExoPlayer)
    participant N as Native server<br/>(GCDWebServer / NanoHTTPD)
    participant JS as JavaScript<br/>(ProxyCacheManager)
    participant O as Origin / CDN
    participant D as Đĩa (blob-util)

    P->>N: GET 127.0.0.1:port/x.ts?__hls_origin_url=...
    N->>JS: event httpServerResponseReceived {requestId, url, headers}
    Note over N: Android: vòng lặp Thread.sleep(10)<br/>iOS: giữ completionBlock
    JS->>O: tải (blob-util / downloadToFile Android)
    O-->>JS: bytes
    JS->>D: ghi temp → verify → promote
    JS->>D: đọc lại file dạng base64
    JS->>N: respond(requestId, code, type, base64Body, headersJson)
    N-->>P: giải mã base64, trả toàn bộ body một lần
```

Các điểm chính:

- Chỉ **HLS** đi qua proxy; `reverseProxyURL` trả URL gốc cho MP4 (`src/ProxyCacheManager.ts:847`). MP4 được tải trước qua `useAsyncCache`.
- URL proxy có dạng `http://127.0.0.1:<port><path>?__hls_origin_url=<url gốc mã hóa>` (`src/Utils/util.ts:173`).
- Playlist được sửa từng dòng: URI segment/sub-playlist được đổi thành URL proxy (`reverseProxyPlaylist`, `src/Utils/util.ts:212`).
- Segment: tải về file tạm, xác minh kích thước, đổi tên nguyên tử, rồi **đọc lại cả file dạng base64** để gửi (`src/ProxyCacheManager.ts:1224`).
- Chính sách cache (`LFUPolicy`, `LFUSizePolicy`), registry lưu bền, `verifiedWrite`, generation guard (`pinGenerationGuard`) đều nằm ở JavaScript.
- Port ngẫu nhiên 49152–65535, thử lại tối đa 3 lần; khi app vào nền thì dừng server (`APP_BACKGROUNDED`).

---

## 3. Lỗi và giới hạn của server hiện tại (R)

| # | Vấn đề | Vị trí | Hậu quả |
|---|---|---|---|
| 1 | `serve()` chờ bằng vòng `Thread.sleep(10)` trên một `HashMap` thường | `android/.../httpServer/Server.kt:16`, `:56` | Data race (ghi từ thread React Native, đọc từ thread NanoHTTPD); tốn CPU; mỗi request chiếm một thread |
| 2 | Body đi qua bridge dạng base64, nguyên khối | `src/Libs/httpProxy.ts:149`, `src/ProxyCacheManager.ts:1224` | Segment 2–10 MB nở thêm ~33 %, nằm trọn trong JS heap, rồi chép thêm lần nữa ở native; player chỉ nhận byte đầu tiên khi JS xong việc |
| 3 | **Lắng nghe trên mọi giao diện mạng** | iOS không đặt `GCDWebServerOption_BindToLocalhost` → `INADDR_ANY` (`GCDWebServer.m:531`); Android `NanoHTTPD(port)` không truyền hostname | Máy khác cùng Wi-Fi gọi được proxy và dùng `__hls_origin_url` để bắt app tải URL bất kỳ (open proxy) |
| 4 | Luôn quảng bá Bonjour bằng `serviceName` | `ios/CacheVideoHttpProxy.mm:109` | Dịch vụ hiện trên mạng nội bộ; có thể dính quyền Local Network của iOS 14+ (cần kiểm trên máy thật) |
| 5 | Mọi xử lý chạy trên JS thread | toàn bộ `ProxyCacheManager` | Khi JS bận (render danh sách, cuộn) thì player chờ |
| 6 | Hai mã nguồn native khác nhau (Kotlin + Objective-C, có kèm mã nguồn GCDWebServer) | `android/`, `ios/` | Hành vi lệch nhau, phải sửa lỗi hai lần |

Lỗi 3 và 4 nên sửa ngay cả khi không làm Rust: thêm `BindToLocalhost = YES`, bỏ Bonjour, và gọi `NanoHTTPD("127.0.0.1", port)`.

---

## 4. Kiến trúc đề xuất

```mermaid
flowchart TB
    subgraph App["Ứng dụng React Native"]
        JS["JavaScript (control plane)<br/>CacheManagerProvider, hooks,<br/>chính sách, sự kiện"]
        TM["TurboModule mỏng<br/>Kotlin + ObjC++"]
        subgraph Core["Lõi Rust (librncv)"]
            S["HTTP server<br/>hyper 1.x, chỉ 127.0.0.1"]
            R["Router<br/>playlist | segment | MP4"]
            C["Cache store<br/>index + file + LRU theo byte"]
            H["HTTP client<br/>reqwest/rustls hoặc callback native"]
            M["Bộ sửa playlist M3U8"]
        end
    end
    P["AVPlayer / ExoPlayer"] -->|GET Range| S
    S --> R --> C
    R --> M
    C -->|miss| H --> O["Origin / CDN"]
    H -->|stream tee: ghi đĩa + trả player| C
    JS <-->|start/stop/config<br/>sự kiện cache| TM <-->|C ABI / JNI| Core
```

### 4.1 Thành phần Rust (K)

| Thành phần | Lựa chọn | Ghi chú |
|---|---|---|
| Runtime | `tokio` (`rt-multi-thread`, 1–2 worker) | Chạy trên thread riêng do Rust tạo; không đụng main thread |
| HTTP server | `hyper` 1.x + `hyper-util` | Đủ thấp để kiểm soát Range và streaming body; `axum` tiện hơn nhưng nặng hơn, không cần router phức tạp |
| HTTP client | `reqwest` + `rustls` + `rustls-platform-verifier` | Xem mục 5.2 về đánh đổi |
| Phân tích M3U8 | `m3u8-rs` hoặc tự viết theo dòng | Logic hiện tại trong `util.ts` đơn giản, dịch thẳng sang Rust được |
| Cache index | file JSON/bincode, hoặc `redb`/SQLite | Ghi nguyên tử (temp → rename), như `verifiedWrite` hiện tại |
| Log | `tracing` → `oslog` (iOS), `android_logger` | |

### 4.2 Hành vi cần giữ nguyên

- Định dạng URL proxy và tham số `__hls_origin_url`.
- Dừng khi vào nền, chạy lại khi về foreground; Apple khuyến nghị đóng socket lắng nghe khi app bị treo và mở lại khi quay về (TN2277) **(W)**. Server Rust phải dừng sạch và bind lại được ngay (`SO_REUSEADDR`).
- Cổng ngẫu nhiên và thử lại 3 lần; `start()` trả về cổng đã bind.
- Lỗi luôn kết thúc bằng một response (400/500), không bao giờ treo request.
- Playlist lưu trên đĩa ở dạng **gốc**; bản sửa tạo lúc trả, vì cổng thay đổi giữa các lần chạy.
- Range: trả 206 + `Content-Range` đúng; chuyển tiếp `Range` lên origin khi cache miss.

### 4.3 Luồng segment khi cache miss (tee streaming)

1. Nhận `GET`, tra index theo cache key (cùng thuật toán với `CacheKeyPolicy` để dùng lại cache cũ).
2. Miss → gửi request lên origin với header đã lọc (bỏ `Host`, `remote-addr`…).
3. Mỗi chunk nhận được: ghi vào file tạm **và** đẩy ngay cho player.
4. Kết thúc: so kích thước với `Content-Length`, đổi tên nguyên tử, cập nhật index, phát sự kiện cho JavaScript.
5. Player ngắt giữa chừng: tùy cấu hình, tải nốt để lưu cache hoặc hủy và xóa file tạm.
6. Hai player cùng xin một segment: request thứ hai đọc theo file đang ghi (hoặc chờ), không tải hai lần.

---

## 5. Ba quyết định thiết kế khó

### 5.1 Ai sở hữu chỉ mục cache?

Hiện nay JavaScript là nguồn sự thật (registry, LFU, generation guard). Khi Rust ghi file, có hai cách:

| | A. Rust sở hữu index | B. JavaScript vẫn sở hữu index |
|---|---|---|
| Cách làm | Rust giữ index, LRU/LFU theo byte, eviction. JS gọi `clearCache`, `removeCachedVideo`, `stats` qua TurboModule | Rust ghi file rồi phát sự kiện `assetWritten {key, path, bytes}`; JS cập nhật registry và ra lệnh xóa |
| Ưu | Một nguồn sự thật, không race giữa hai bên; eviction chạy cả khi JS bận | Thay đổi ít; giữ được `LFUSizePolicy` và test Jest hiện có |
| Nhược | Phải viết lại policy và kiểm thử bằng Rust; `MemoryCachePolicyInterface` tùy biến của người dùng khó giữ | Hai bên cùng đụng một file (Rust phục vụ, JS xóa) → cần khóa/generation; vẫn phụ thuộc JS cho eviction |
| Hợp với | Giai đoạn cuối | Giai đoạn chuyển tiếp |

Đề xuất: **B trước, A sau**. Ở B, Rust kiểm tra generation do JS cấp trước khi promote, như `pinGenerationGuard` làm hiện nay.

### 5.2 HTTP client cho origin

| Cách | Ưu | Nhược |
|---|---|---|
| `reqwest` + `rustls` (+ `rustls-platform-verifier`) | Toàn bộ trong Rust, streaming tự nhiên, giống nhau trên hai nền tảng | Không dùng interceptor OkHttp của app, không theo proxy hệ thống, không theo cấu hình trust/pinning của app; tăng kích thước binary |
| Callback sang client native (OkHttp trên Android, `URLSession` trên iOS) qua trait Rust | Giữ đúng hành vi mạng hiện tại (Android đang dùng `OkHttpClientProvider` của React Native) | Phức tạp: phải stream byte qua FFI theo chunk; hai phần cài đặt |

Đề xuất: mặc định `reqwest`; để một trait `OriginFetcher` để app cần pinning/interceptor có thể cắm client native.

### 5.3 Cách nối Rust với React Native

| Cách | Mô tả | Rủi ro |
|---|---|---|
| `uniffi-bindgen-react-native` | Sinh TurboModule (C++/JSI) trực tiếp từ `#[uniffi::export]`; Mozilla và Filament phát hành **(W)** | Chưa tới 1.0 (dòng 0.31.0-x), sắp đổi tên thành `uniffi-bindgen-javascript` **(W)**; thêm một bước sinh mã |
| TurboModule viết tay mỏng + C ABI/JNI | Giữ nguyên `NativeCacheVideoHttpProxy.ts`; Kotlin gọi `.so` qua JNI (crate `jni`), ObjC++ gọi hàm `extern "C"` trong xcframework | Viết tay vài hàm glue; API nhỏ nên ít việc |

Đề xuất: **viết tay**, vì API rất nhỏ (`start`, `stop`, `configure`, vài lệnh cache, một kênh sự kiện) và README cam kết giữ nguyên public API. Đánh giá lại `uniffi` khi nó ra 1.0.

Đóng gói:

- Android: `cargo-ndk` build `arm64-v8a`, `armeabi-v7a`, `x86_64` (emulator) → `jniLibs/`; gọi trong Gradle hoặc build sẵn rồi phát hành kèm gói npm.
- iOS: build `aarch64-apple-ios`, `aarch64-apple-ios-sim`, `x86_64-apple-ios` → `xcodebuild -create-xcframework` → khai báo `vendored_frameworks` trong podspec.
- Phát hành **binary build sẵn** trong gói npm để người dùng không cần cài Rust; Expo prebuild vẫn chạy như cũ.

---

## 6. Lưu ý riêng từng nền tảng

**iOS**

- Bind `127.0.0.1` không cần quyền Local Network; bỏ Bonjour **(K, cần thử trên máy)**.
- ATS: plugin Expo đã thêm ngoại lệ chỉ cho `localhost`/`127.0.0.1` — giữ nguyên.
- AVPlayer với HLS: cần `Content-Type` playlist đúng (`application/vnd.apple.mpegurl` hoặc `application/x-mpegurl`); với file MP4 qua proxy, AVPlayer đòi Range/206 chuẩn **(K)**.
- Vào nền: socket có thể bị hệ thống thu hồi mà app không được báo; nên dừng server và bind lại khi quay về **(W)**. Nếu cần phát âm thanh nền thì phải giữ server sống; khi đó kiểm tra socket còn dùng được hay không.

**Android**

- `network-security-config` chỉ mở cleartext cho `127.0.0.1` — giữ nguyên.
- ExoPlayer/Media3 cũng có `CacheDataSource` riêng; proxy vẫn có ích để dùng một cache chung cho cả hai nền tảng và cho `react-native-video`.
- Doze/vào nền: hành vi hiện tại là dừng server; giữ như vậy.
- Đặt `panic = "abort"` hoặc bọc `catch_unwind` tại biên FFI để panic không làm sập app một cách khó hiểu.

---

## 7. Hiện trạng các dự án tương tự (W)

- `xue_hua_video_cache` (Flutter, Apache-2.0): lõi Rust gọi qua `flutter_rust_bridge` 2.12, build bằng Cargokit; gồm proxy localhost, LRU bộ nhớ + đĩa, pool tải theo Range (segment 2 MB mặc định), nhận diện MP4/M3U8; bind `127.0.0.1`, cần ngoại lệ ATS và cleartext như repo này. Trang gói không nói dùng crate HTTP nào. Đây là bằng chứng gần nhất rằng mô hình "proxy Rust trong app di động" chạy được trên cả iOS và Android.
- `stream-download`: crate Rust tải stream vào cache cục bộ; có thể tham khảo phần lưu theo khoảng byte.
- Ý tưởng đáng mượn từ gói Dart `streaming_video_cache`: chỉ cache các khoảng byte đã phát, có giới hạn LRU.
- Thế hệ trước không dùng Rust: KTVHTTPCache (iOS), AndroidVideoCache (Android) **(K)**.

---

## 8. Lộ trình đề xuất

| Giai đoạn | Nội dung | Kết quả kiểm chứng |
|---|---|---|
| 0. Sửa nhanh (không Rust) | Bind `127.0.0.1`, bỏ Bonjour, thay `HashMap` + `sleep` bằng `ConcurrentHashMap` + `CompletableFuture` | Test Jest hiện có vẫn qua; máy khác trong LAN không gọi được proxy |
| 1. Spike | Crate Rust tối thiểu: server hyper trả file tĩnh có Range, đóng gói xcframework + `.so`, gọi từ TurboModule | Phát một HLS đã cache sẵn trên iPhone và Android thật; đo kích thước binary mỗi ABI và thời gian khởi động |
| 2. Data plane, index ở JS (5.1-B) | Playlist + segment + tee streaming + sửa playlist trong Rust; sự kiện `assetWritten` cho JS | So sánh với bản cũ: thời gian tới byte đầu, bộ nhớ JS heap khi cuộn danh sách video, tỷ lệ cache hit |
| 3. Index trong Rust (5.1-A) | LRU theo byte, eviction, registry, `clearCache` | Bỏ được `verifiedWrite`/registry khỏi JS; test chuyển sang `cargo test` + test tích hợp |
| 4. Mở rộng | MP4 qua proxy (Range), prefetch trong Rust, khôi phục khi mất mạng | |

Việc cần đo, **chưa có số**: kích thước binary (tokio + hyper + rustls) cho từng ABI; thời gian tới byte đầu tiên trước và sau; bộ nhớ đỉnh khi phát HLS 1080p.

---

## 9. Nguồn

**(R) Đọc trong mã nguồn repo** (commit `b0067d0`):

- `android/src/main/java/com/cachevideo/httpServer/Server.kt`, `CacheVideoHttpProxyModule.kt`
- `ios/CacheVideoHttpProxy.mm`, `ios/GCDWebServer/GCDWebServer/Core/GCDWebServer.m`
- `src/NativeCacheVideoHttpProxy.ts`, `src/Libs/httpProxy.ts`, `src/ProxyCacheManager.ts`, `src/Utils/util.ts`, `src/Utils/constants.ts`, `README.md`

**(W) Tra trên web:**

- [Introducing Uniffi for React Native: Rust-Powered Turbo Modules — Mozilla Hacks](https://hacks.mozilla.org/2024/12/introducing-uniffi-for-react-native-rust-powered-turbo-modules/)
- [uniffi-bindgen-react-native — tài liệu](https://jhugman.github.io/uniffi-bindgen-react-native) · [bản 0.31.0-6](https://newreleases.io/project/github/jhugman/uniffi-bindgen-react-native/release/0.31.0-6)
- [Apple TN2277 Networking and Multitasking](https://developer.apple.com/library/prerelease/mac/technotes/tn2277/_index.html)
- [Apple Developer Forums: TCP server socket for localhost broken after background](https://developer.apple.com/forums/thread/85038)
- [xue_hua_video_cache (pub.dev)](https://pub.dev/packages/xue_hua_video_cache)
- [stream-download (docs.rs)](https://docs.rs/crate/stream-download/0.24.2)
- [streaming_video_cache (pub.dev)](https://pub.dev/documentation/streaming_video_cache/latest/)

**(K) Kiến thức sẵn có, chưa kiểm chứng:** lựa chọn crate ở mục 4.1, yêu cầu Range của AVPlayer, iOS không hỏi quyền Local Network khi chỉ bind loopback, KTVHTTPCache/AndroidVideoCache.

---

## Phụ lục A. Các phương án đã cân nhắc và lý do chọn Rust

Quyết định ngày 2026-12-07: **Rust là lõi chung lâu dài.** Các phương án khác:

### A.1 Không dùng proxy, dùng cache sẵn của player

- **Android, Media3/ExoPlayer (`SimpleCache` + `CacheDataSource`):** cache nằm trong player, hỗ trợ HLS, DASH, MP4, Range, LRU theo dung lượng, prefetch. Đây là cách tốt nhất trên riêng Android. `react-native-video` 6+ có tùy chọn `bufferConfig.cacheSizeMB` trên Android **(K, cần kiểm theo phiên bản)**.
- **iOS không có cách tương đương cho HLS:** `AVAssetResourceLoaderDelegate` chạy tốt với MP4 nhưng khó cache segment HLS; `AVAssetDownloadURLSession` tải cả video để xem offline, app không tự làm LRU được **(K)**.
- **Không chọn vì:** mỗi nền tảng một cách, không có chung chính sách cache, API prefetch và hành vi. iOS vẫn cần proxy.

### A.2 Proxy native riêng từng nền tảng, viết lại đúng cách

- iOS: `GCDWebServerStreamedResponse`, SwiftNIO hoặc `NWListener`; tham khảo KTVHTTPCache. Android: NanoHTTPD trả chunked, Ktor CIO; tham khảo AndroidVideoCache (đã ngừng phát triển) **(K)**.
- Tốc độ gần bằng Rust, vì cái chậm là vòng JavaScript/base64, không phải ngôn ngữ. Ít công nhất.
- **Không chọn làm đích lâu dài vì:** hai mã nguồn, sửa lỗi hai lần, hành vi dễ lệch; Kotlin/Swift vẫn có thể dính data race như `Server.kt`. Phần sửa nhanh vẫn được dùng ở giai đoạn 0.

### A.3 Lõi chung bằng ngôn ngữ khác

| Phương án | Ưu | Lý do không chọn |
|---|---|---|
| **C++** (cpp-httplib, Boost.Beast, libcurl) | Ghép thẳng với C++ TurboModule; nhiều thư viện | Không an toàn bộ nhớ; crash trong proxy là crash cả app, khó tìm |
| **Go** (gomobile) | `net/http` chắc chắn, viết server nhanh nhất | Có garbage collector và runtime riêng, binary nặng hơn; gomobile giới hạn kiểu; runtime Go khi app iOS vào nền cần xử lý thêm **(K)** |
| **Kotlin Multiplatform** (Ktor CIO) | Đội Android quen Kotlin | Hệ sinh thái server trên iOS còn mỏng; nối vào React Native qua nhiều lớp |

### A.4 Bảng so sánh

| Tiêu chí | Cache của player | Native viết đúng | **Rust** | C++ | Go |
|---|---|---|---|---|---|
| Tốc độ | Tốt nhất (Android) | Rất tốt | Rất tốt | Rất tốt | Tốt |
| Một mã nguồn | Không | Không | **Có** | Có | Có |
| An toàn bộ nhớ / đa luồng | Có | Một phần | **Có, kiểm lúc biên dịch** | Không | Có (có GC) |
| Công sức | Ít | Ít–vừa | Vừa–nhiều | Vừa–nhiều | Vừa |
| Kích thước app | Không tăng | Không tăng | Tăng vừa (cần đo) | Tăng ít | Tăng nhiều hơn |
| HLS trên iOS | Không | Có | Có | Có | Có |

### A.5 Vì sao Rust

- Một mã nguồn cho iOS và Android, hành vi giống nhau.
- An toàn bộ nhớ và đa luồng được trình biên dịch kiểm tra; loại hẳn nhóm lỗi như data race ở `Server.kt` hay crash bộ nhớ của C++.
- Không có garbage collector: bộ nhớ ổn định khi stream video.
- Hệ sinh thái mạng chín muồi (`tokio`, `hyper`, `reqwest`, `rustls`); đã có app di động lớn dùng lõi Rust và có tiền lệ proxy video Rust trên di động (mục 7).
- Dùng lại được cho Flutter hoặc desktop sau này.

**Cái giá chấp nhận:** đội phải học Rust; thêm bước build cho hai nền tảng (phát hành binary build sẵn để người dùng thư viện không cần Rust); kích thước app tăng, sẽ đo ở giai đoạn Spike.

---

## Phụ lục B. TurboModule trong thiết kế này

### B.1 TurboModule là gì

- Cách viết native module trong kiến trúc mới của React Native (mặc định từ RN 0.76).
- Dựa trên **JSI**: JavaScript gọi thẳng hàm C++ thay vì gửi JSON qua bridge.
- **Codegen** đọc file spec TypeScript (ở repo là `src/NativeCacheVideoHttpProxy.ts`) và sinh lớp C++, interface Kotlin, protocol Objective-C. Phía native cài sai chữ ký thì build hỏng.
- Khởi tạo khi cần (lazy); có thể gọi đồng bộ.
- TurboModule dành cho logic không có giao diện; thành phần giao diện native dùng Fabric (ví dụ `react-native-video`).

### B.2 Điểm yếu và cách thiết kế né

| Điểm yếu | Dấu vết trong repo (R) | Cách thiết kế Rust né |
|---|---|---|
| Codegen không có kiểu tiện cho dữ liệu nhị phân | Body video gửi bằng base64 qua `respond()` | Byte video không qua TurboModule; đi thẳng từ Rust tới player |
| Kiểu phức tạp hỗ trợ kém | Header truyền bằng chuỗi `headersJson` | Giữ API điều khiển nhỏ, kiểu đơn giản |
| Một spec chung cho hai nền tảng | iOS phải có hàm giả `downloadToFile` trả `NOT_IMPLEMENTED` | Logic nằm trong Rust, chung cho hai nền tảng |
| `null` vẫn lọt qua lúc chạy | Tham số Kotlin không-null nhận `null` làm sập React instance | Kiểm tra đầu vào tại biên FFI; Rust dùng `Option` |
| Lỗi native làm sập cả app | — | Rust an toàn bộ nhớ; bọc `catch_unwind` tại biên FFI |
| Luồng khó làm đúng | Ghi chú tránh deadlock khi `dispatch_sync` lên main thread | Rust chạy trên runtime riêng; chỉ báo sự kiện về luồng JavaScript |
| Gọi đồng bộ có thể chặn JavaScript | — | Mọi việc tốn thời gian trả `Promise` |
| Phức tạp, khó debug, build lâu, không chạy trong Expo Go | README yêu cầu dev build | Chấp nhận; giữ glue Kotlin/ObjC++ mỏng nhất có thể |

### B.3 Vai trò của TurboModule sau khi chuyển sang Rust

TurboModule chỉ còn là **cầu điều khiển**: `start`, `stop`, `configure`, lệnh cache (`clearCache`, `removeCachedVideo`, thống kê) và một kênh sự kiện (`assetWritten`, trạng thái server). Dữ liệu video không bao giờ đi qua nó.
