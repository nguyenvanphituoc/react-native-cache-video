export type ListVideo = { title: string; thumb: string; sources: string[] };

// The videos of `scripts/origin/server.mjs` on the development machine, which
// the Release cells play: no public network decides their result.
export const localVideos: ListVideo[] = [
  'ts/index.m3u8',
  'fmp4/index.m3u8',
  'byterange/index.m3u8',
  'hd/index.m3u8',
  'video.mp4',
].map((path) => ({
  title: path,
  thumb:
    'https://storage.googleapis.com/gtv-videos-bucket/sample/images/BigBuckBunny.jpg',
  sources: [`http://127.0.0.1:8899/${path}`],
}));

export const mediaJSON = {
  categories: [
    {
      name: 'Movies',
      videos: [
        {
          description:
            "Big Buck Bunny tells the story of a giant rabbit with a heart bigger than himself. When one sunny day three rodents rudely harass him, something snaps... and the rabbit ain't no bunny anymore! In the typical cartoon tradition he prepares the nasty rodents a comical revenge.\n\nLicensed under the Creative Commons Attribution license\nhttp://www.bigbuckbunny.org",
          sources: ['http://content.jwplatform.com/manifests/vM7nH0Kl.m3u8'],
          subtitle: 'By Blender Foundation',
          thumb:
            'https://storage.googleapis.com/gtv-videos-bucket/sample/images/BigBuckBunny.jpg',
          title: 'Big Buck Bunny',
        },
        {
          description:
            'Introducing Chromecast. The easiest way to enjoy online video and music on your TV—for the times that call for bigger joyrides. For $35. Learn how to use Chromecast with YouTube and more at google.com/chromecast.',
          sources: [
            'https://res.cloudinary.com/dannykeane/video/upload/sp_full_hd/q_80:qmax_90,ac_none/v1/dk-memoji-dark.m3u8',
          ],
          subtitle: 'By Google',
          thumb:
            'https://storage.googleapis.com/gtv-videos-bucket/sample/images/ForBiggerFun.jpg',
          title: 'For Bigger Joyrides',
        },
        {
          description: 'The first Blender Open Movie from 2006',
          sources: [
            'http://sample.vodobox.net/skate_phantom_flex_4k/skate_phantom_flex_4k.m3u8',
          ],
          subtitle: 'By Blender Foundation',
          thumb:
            'https://storage.googleapis.com/gtv-videos-bucket/sample/images/ElephantsDream.jpg',
          title: 'Elephant Dream',
        },
        // {
        //   description:
        //     'HBO GO now works with Chromecast -- the easiest way to enjoy online video on your TV. For when you want to settle into your Iron Throne to watch the latest episodes. For $35.\nLearn how to use Chromecast with HBO GO and more at google.com/chromecast.',
        //   sources: [
        //     'https://devimages.apple.com.edgekey.net/streaming/examples/bipbop_16x9/bipbop_16x9_variant.m3u8',
        //   ],
        //   subtitle: 'By Google',
        //   thumb:
        //     'https://storage.googleapis.com/gtv-videos-bucket/sample/images/ForBiggerBlazes.jpg',
        //   title: 'For Bigger Blazes',
        // },
        {
          description:
            "Introducing Chromecast. The easiest way to enjoy online video and music on your TV—for when Batman's escapes aren't quite big enough. For $35. Learn how to use Chromecast with Google Play Movies and more at google.com/chromecast.",
          sources: [
            'https://bitdash-a.akamaihd.net/content/sintel/hls/playlist.m3u8',
          ],
          subtitle: 'By Google',
          thumb:
            'https://storage.googleapis.com/gtv-videos-bucket/sample/images/ForBiggerEscapes.jpg',
          title: 'For Bigger Escape',
        },
        {
          description:
            'Introducing Chromecast. The easiest way to enjoy online video and music on your TV. For $35.  Find out more at google.com/chromecast.',
          sources: [
            'https://d1gnaphp93fop2.cloudfront.net/videos/multiresolution/rendition_new10.m3u8',
          ],
          subtitle: 'By Google',
          thumb:
            'https://storage.googleapis.com/gtv-videos-bucket/sample/images/ForBiggerEscapes.jpg',
          title: 'For Bigger Fun',
        },
        {
          description:
            "Introducing Chromecast. The easiest way to enjoy online video and music on your TV—for when you want to make Buster's big meltdowns even bigger. For $35. Learn how to use Chromecast with Netflix and more at google.com/chromecast.",
          sources: ['https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8'],
          subtitle: 'By Google',
          thumb:
            'https://storage.googleapis.com/gtv-videos-bucket/sample/images/ForBiggerMeltdowns.jpg',
          title: 'For Bigger Meltdowns',
        },
        {
          description:
            'Sintel is an independently produced short film, initiated by the Blender Foundation as a means to further improve and validate the free/open source 3D creation suite Blender. With initial funding provided by 1000s of donations via the internet community, it has again proven to be a viable development model for both open 3D technology as for independent animation film.\nThis 15 minute film has been realized in the studio of the Amsterdam Blender Institute, by an international team of artists and developers. In addition to that, several crucial technical and creative targets have been realized online, by developers and artists and teams all over the world.\nwww.sintel.org',
          sources: [
            'https://diceyk6a7voy4.cloudfront.net/e78752a1-2e83-43fa-85ae-3d508be29366/hls/fitfest-sample-1_Ott_Hls_Ts_Avc_Aac_16x9_1280x720p_30Hz_6.0Mbps_qvbr.m3u8',
          ],
          subtitle: 'By Blender Foundation',
          thumb:
            'https://storage.googleapis.com/gtv-videos-bucket/sample/images/ForBiggerJoyrides.jpg',
          title: 'Sintel',
        },
        {
          description:
            'Smoking Tire takes the all-new Subaru Outback to the highest point we can find in hopes our customer-appreciation Balloon Launch will get some free T-shirts into the hands of our viewers.',
          sources: ['https://assets.afcdn.com/video49/20210722/v_645516.m3u8'],
          subtitle: 'By Garage419',
          thumb:
            'https://storage.googleapis.com/gtv-videos-bucket/sample/images/ForBiggerMeltdowns.jpg',
          title: 'Subaru Outback On Street And Dirt',
        },
        {
          description:
            'Tears of Steel was realized with crowd-funding by users of the open source 3D creation tool Blender. Target was to improve and test a complete open and free pipeline for visual effects in film - and to make a compelling sci-fi film in Amsterdam, the Netherlands.  The film itself, and all raw material used for making it, have been released under the Creatieve Commons 3.0 Attribution license. Visit the tearsofsteel.org website to find out more about this, or to purchase the 4-DVD box with a lot of extras.  (CC) Blender Foundation - http://www.tearsofsteel.org',
          sources: [
            'http://commondatastorage.googleapis.com/gtv-videos-bucket/sample/TearsOfSteel.mp4',
          ],
          subtitle: 'By Blender Foundation',
          thumb:
            'https://storage.googleapis.com/gtv-videos-bucket/sample/images/Sintel.jpg',
          title: 'Tears of Steel',
        },
        {
          description:
            "The Smoking Tire heads out to Adams Motorsports Park in Riverside, CA to test the most requested car of 2010, the Volkswagen GTI. Will it beat the Mazdaspeed3's standard-setting lap time? Watch and see...",
          sources: [
            'http://commondatastorage.googleapis.com/gtv-videos-bucket/sample/VolkswagenGTIReview.mp4',
          ],
          subtitle: 'By Garage419',
          thumb:
            'https://storage.googleapis.com/gtv-videos-bucket/sample/images/TearsOfSteel.jpg',
          title: 'Volkswagen GTI Review',
        },
        {
          description:
            'The Smoking Tire is going on the 2010 Bullrun Live Rally in a 2011 Shelby GT500, and posting a video from the road every single day! The only place to watch them is by subscribing to The Smoking Tire or watching at BlackMagicShine.com',
          sources: [
            'http://commondatastorage.googleapis.com/gtv-videos-bucket/sample/WeAreGoingOnBullrun.mp4',
          ],
          subtitle: 'By Garage419',
          thumb:
            'https://storage.googleapis.com/gtv-videos-bucket/sample/images/SubaruOutbackOnStreetAndDirt.jpg',
          title: 'We Are Going On Bullrun',
        },
        {
          description:
            'The Smoking Tire meets up with Chris and Jorge from CarsForAGrand.com to see just how far $1,000 can go when looking for a car.The Smoking Tire meets up with Chris and Jorge from CarsForAGrand.com to see just how far $1,000 can go when looking for a car.',
          sources: [
            'http://commondatastorage.googleapis.com/gtv-videos-bucket/sample/WhatCarCanYouGetForAGrand.mp4',
          ],
          subtitle: 'By Garage419',
          thumb:
            'https://storage.googleapis.com/gtv-videos-bucket/sample/images/Sintel.jpg',
          title: 'What care can you get for a grand?',
        },
      ],
    },
  ],
};
