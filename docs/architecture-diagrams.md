# Sơ đồ kiến trúc

Mô tả cách thư viện hoạt động, Rust core được tạo và build ra sao, và đường đi từ React Native tới
native. Các sơ đồ được rút ra từ việc đọc mã nguồn.

## 1. Cách dự án hoạt động

Thư viện chạy một HTTP server trên `127.0.0.1` ngay trong app. Player xin video từ server này, server
lấy từ cache hoặc từ CDN. Prop `rustPlayback` chọn một trong hai luồng. Ở luồng Rust, dữ liệu video
không đi qua JavaScript.

```mermaid
flowchart LR
  subgraph js_path["Mặc định: JavaScript xử lý request"]
    P1["Video player"] --> S1["Server native<br/>GCDWebServer / NanoHTTPD"]
    S1 -->|"event"| M1["CacheManager (JS)<br/>parse, tải, lưu cache"]
    M1 -->|"respond"| S1
    M1 --> O1["CDN + file cache"]
  end

  subgraph rust_path["rustPlayback: Rust tự xử lý HLS"]
    P2["Video player"] --> S2["Rust server<br/>hyper + tokio"]
    S2 --> O2["CDN + file cache"]
    M2["CacheManager (JS)<br/>index, xóa cache"] -->|"start, stop, poll 500 ms"| S2
  end
```

## 2. Rust server được tạo lúc chạy

Server chỉ được tạo khi app vào foreground và provider gọi `enableBridgeServer(port)`.

```mermaid
flowchart TD
  A["CacheManagerProvider rustPlayback<br/>enableBridgeServer(port ngẫu nhiên)"]
  B["startRustCore() trong src/Libs/rustCore.ts<br/>rustServe(port, cacheFolder, denylist)"]
  C["TurboModule CacheVideoHttpProxy<br/>iOS: rncv_core_serve, Android: RustCore.serve"]
  D["rust/src/lib.rs: serve()<br/>một server duy nhất (static Mutex)"]
  E["rust/src/server.rs: Server::listen()<br/>bind 127.0.0.1, tokio 2 thread, hyper HTTP/1"]
  F["Trả port về JS, state = ready<br/>URL video đổi sang 127.0.0.1:port"]
  R["Thử lại với port khác"]
  X["state = failed<br/>player dùng URL gốc"]

  A --> B --> C --> D --> E
  E -->|"thành công"| F
  E -->|"lỗi"| R
  R -->|"còn lượt"| B
  R -->|"hết lượt"| X
```

Nếu app có `urlKeyExtractor`, proxy JavaScript được dùng thay, vì Rust không chạy được hàm đó.

## 3. Build Rust và cách native nhận ra nó

Việc nhận ra dựa vào file có nằm đúng chỗ lúc build hay không.

```mermaid
flowchart TD
  SRC["rust/ (crate rncv_core)<br/>bash scripts/rust/build.sh ios hoặc android"]

  subgraph ios["iOS"]
    I1["staticlib .a, 3 target<br/>rust/dist/ios/RncvCore.xcframework"]
    I2["pod install: podspec<br/>có file thì thêm vendored_frameworks"]
    I3["Lúc compile CacheVideoHttpProxy.mm<br/>__has_include('rncv_core.h')"]
    I4["Gọi C ABI (rust/src/ios.rs)<br/>rncv_core_serve, _poll, _stop"]
    I1 --> I2 --> I3 --> I4
  end

  subgraph android["Android"]
    A1["cdylib .so, 4 ABI<br/>rust/dist/android/jniLibs và maven"]
    A2["android/build.gradle<br/>jniLibs.srcDir đóng .so vào APK"]
    A3["Lúc chạy: RustCore.kt<br/>System.loadLibrary('rncv_core')"]
    A4["Khớp tên JNI (rust/src/android.rs)<br/>Java_com_cachevideo_RustCore_*"]
    A1 --> A2 --> A3 --> A4
  end

  SRC --> I1
  SRC --> A1
```

Thiếu Rust core thì app vẫn build được, chỉ các lệnh start của Rust (`rustStart`, `rustServe`) bị
reject. Trên iOS phải chạy `build.sh ios` trước `pod install`.

## 4. Bare React Native và Expo

Cả hai dùng chung autolinking và cùng một mã native. Khác nhau ở chỗ ai khai báo quyền gọi
`127.0.0.1`. Expo Go không chạy được vì thư viện có mã native.

```mermaid
flowchart TD
  subgraph bare["Bare (example/)"]
    B1["Có sẵn ios/ và android/"]
    B2["Sửa tay<br/>Info.plist ATS, network security config<br/>Maven repo (nếu dùng Rust)"]
    B1 --> B2
  end

  subgraph expo["Expo (example-expo/)"]
    E1["app.json: plugins<br/>expo prebuild sinh ios/ và android/"]
    E2["app.plugin.js làm hộ<br/>Info.plist ATS, network security config<br/>Maven repo cho certificate verifier"]
    E1 --> E2
  end

  L["Autolinking<br/>tìm podspec (iOS) và android/ (Gradle)"]
  G["Codegen đọc codegenConfig<br/>sinh RNCacheVideoHttpProxySpec"]

  B2 --> L
  E2 --> L
  L --> G
```

## 5. JSI và New Architecture

Thư viện không viết JSI bằng tay. Nó khai báo một spec TypeScript, codegen sinh lớp C++/JSI, còn
phần viết tay là ObjC++ và Kotlin. Rust đứng sau lớp đó và không biết gì về React Native.

```mermaid
flowchart TD
  J["JS (Hermes): CacheVideoHttpProxy<br/>src/Libs/httpProxy.ts"]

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
| `package.json`, mục `codegenConfig` | tên spec `RNCacheVideoHttpProxySpec` |
| `ios/CacheVideoHttpProxy.mm`, `getTurboModule` | nối module iOS vào lớp JSI |
| `android/.../CacheVideoHttpProxyPackage.kt` | đăng ký `isTurboModule = true` |
| `react-native-cache-video.podspec`, `install_modules_dependencies` | kéo phụ thuộc New Architecture |
| `example/`, `example-expo/` | bật `newArchEnabled` |

## Lưu ý

- Gói npm không chứa Rust core: `package.json` không đóng gói `rust/`. Người cài từ npm chỉ dùng được
  proxy JavaScript. Nếu họ bật `rustPlayback`, server báo `failed` và video phát từ URL gốc, không tự
  chuyển sang proxy JavaScript.
- Trong `src/Libs/httpProxy.ts`, ở chế độ bridgeless `global.__turboModuleProxy` không tồn tại, nên
  mã đi nhánh `NativeModules`. Nhánh đó vẫn trỏ tới đúng TurboModule qua `nativeModuleProxy` (đọc từ
  mã React Native 0.81.6, chưa chạy để kiểm chứng).

Chi tiết về Rust core: [rust/README.md](../rust/README.md).
