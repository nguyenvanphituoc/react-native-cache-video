// Host-app-only config plugin (not part of the library).
//
// Some pods declare resource bundles for an iOS version older than the SDK can
// build (Xcode 27 rejects anything under 15.0), so raise them to the app's
// minimum in the generated Podfile.
const { withPodfile } = require('expo/config-plugins');
const {
  mergeContents,
} = require('@expo/config-plugins/build/utils/generateCode');

const RAISE_POD_TARGETS = `    installer.pods_project.targets.each do |target|
      target.build_configurations.each do |config|
        minimum = podfile_properties['ios.deploymentTarget'] || '15.1'
        current = config.build_settings['IPHONEOS_DEPLOYMENT_TARGET']
        if current && Gem::Version.new(current) < Gem::Version.new(minimum)
          config.build_settings['IPHONEOS_DEPLOYMENT_TARGET'] = minimum
        end
      end
    end`;

module.exports = (config) =>
  withPodfile(config, (cfg) => {
    cfg.modResults.contents = mergeContents({
      tag: 'cache-video-example-pod-deployment-target',
      src: cfg.modResults.contents,
      newSrc: RAISE_POD_TARGETS,
      anchor: /post_install do \|installer\|/,
      offset: 1,
      comment: '#',
    }).contents;
    return cfg;
  });
