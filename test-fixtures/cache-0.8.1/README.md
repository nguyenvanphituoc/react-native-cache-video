# A cache folder as version 0.8.1 leaves it

Read by `rust/tests/fixture_081.rs` (`bash scripts/rust/test.sh fixture_081`). The core and the upgrade from
0.8.1 are checked against it, so do not regenerate it with a later version.

| file here | name in the app's cache folder | what it is |
|---|---|---|
| `rncv-core-index.json` | the same | the core's index, as the 0.8.1 core wrote it: it migrated the registry, then served the HLS video twice |
| `js-registry.json` | `react-native-cache-video` | the JavaScript registry, version 2. The core reads it only when there is no index |
| `react-native-cache-video-v1.mp4` | the same | a loose file: neither the index nor the registry names it |
| `react-native-cache-video-v2.ts` | the same | a loose file |

The index and the registry hold the same three videos. Their files are not stored here: the index names each
one with its size, and the test writes that many bytes. One video is listed but its file is never written.

| address | file name after `react-native-cache-video-` | bytes | written by the test |
|---|---|---|---|
| `https://cdn.example.com/hls/index.m3u8` | `5267FFB8.m3u8` | 96 | yes |
| `https://cdn.example.com/hls/seg0.ts` | `4AA2BDDF.ts` | 188 | yes |
| `https://cdn.example.com/hls/seg1.ts` | `4AA3323E.ts` | 188 | yes |
| `https://cdn.example.com/video/movie.mp4` | `7C4AB6B4.mp4` | 512 | yes |
| `https://cdn.example.com/video/gone.mp4` | `4D32EFE9.mp4` | 256 | no |

The names are those the default key policy derives from the addresses. The folder in the registry's paths is a
placeholder: the core takes only the file name from a path.
