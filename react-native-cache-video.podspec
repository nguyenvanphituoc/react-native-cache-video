require "json"

package = JSON.parse(File.read(File.join(__dir__, "package.json")))

Pod::Spec.new do |s|
  s.name         = "react-native-cache-video"
  s.version      = package["version"]
  s.summary      = package["description"]
  s.homepage     = package["homepage"]
  s.license      = package["license"]
  s.authors      = package["author"]

  s.platforms    = { :ios => "15.1" }
  s.source       = { :git => "https://github.com/nguyenvanphituoc/react-native-cache-video.git", :tag => "#{s.version}" }

  s.source_files = "ios/**/*.{h,m,mm}"

  # The Rust core is linked only when `scripts/rust/build.sh ios` has run before
  # `pod install`. Without it `rustServe` rejects.
  rust_core = "rust/dist/ios/RncvCore.xcframework"
  if File.exist?(File.join(__dir__, rust_core))
    s.vendored_frameworks = rust_core
    s.frameworks = "Security", "CoreFoundation"
  end

  # The core reads the size and time of the files it caches.
  s.resource_bundles = {
    "react_native_cache_video_privacy" => ["ios/PrivacyInfo.xcprivacy"]
  }

  # RN >= 0.71 always provides this helper; the library is New-Architecture-only.
  install_modules_dependencies(s)
end
