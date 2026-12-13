# Documentation index

Where to find what. The project overview, installation and usage scenarios are in the [root README](../README.md).

## For users

- [configuration.md](configuration.md): every option of `CoreConfig`, the typed calls, key rules, provider and prefetch options
- [security.md](security.md): what the local server does, what the Rust core adds, what it does not protect against
- [hls-and-ranges.md](hls-and-ranges.md): how prefetch treats master playlists, and the byte-range status
- [performance.md](performance.md): the Rust core against the JavaScript proxy, and what is not measured
- [known-issues.md](known-issues.md): known limitations and the list of fixed bugs
- [migration-rust-core.md](migration-rust-core.md): moving to the Rust core as the default engine
- [../CHANGELOG.md](../CHANGELOG.md): release history

## For contributors

- [../CONTRIBUTING.md](../CONTRIBUTING.md): development workflow, commit messages, the 300-line file limit, publishing
- [../REVIEW.md](../REVIEW.md): guidance for automated code review
- [device-verification-runbook.md](device-verification-runbook.md): verifying a change on devices
- [android-download-device-verification-runbook.md](android-download-device-verification-runbook.md): the Android streamed-download check on a device
- [stacks/library-react-native.md](stacks/library-react-native.md): the stack profile (layers, rules, verification, known gaps)
- [stacks/research/react-native-library.md](stacks/research/react-native-library.md): research notes behind the stack profile

## Architecture

- [architecture.md](architecture.md): how it works, flow diagrams, legacy modes, supported architecture
- [architecture-diagrams.md](architecture-diagrams.md): the two engines, the control surface, and the path from React Native to native code
- [../rust/README.md](../rust/README.md): the Rust core

## History

- [baseline/](baseline/): measurements and reports of the Rust core work (performance, device matrices, security test, go/no-go)
- [planning/](planning/): plans, including the HLS caching completion plan, the New Architecture migration plan and the 300-line refactor plan
- [stacks/](stacks/): the stack profile and its research
