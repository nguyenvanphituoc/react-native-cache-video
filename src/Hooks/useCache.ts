import { useCallback, useEffect, useRef, useState } from 'react';

import { THRESH_HOLD_TIMEOUT } from '../Utils/constants';
import { useProxyCacheManager } from './useProxyCacheProvider';

export const useAsyncCache = () => {
  const currentVideoUrl = useRef<string | undefined>(undefined);
  // The address the app gave for what is shown.
  const shownFor = useRef<string | undefined>(undefined);
  // The address asked for last: an answer about another one is dropped.
  const wantedUrl = useRef<string | undefined>(undefined);
  const updateTimer = useRef<ReturnType<typeof setTimeout>>();
  const [cachedVideoUrl, setVideoUrl] = useState<string | undefined>(undefined);
  //
  const { cacheManager } = useProxyCacheManager();

  const delayUpdateVideo = useCallback((videoFile?: string, url?: string) => {
    clearTimeout(updateTimer.current);
    updateTimer.current = setTimeout(() => {
      shownFor.current = url;
      if (currentVideoUrl.current !== videoFile) {
        // wait for video load first video then play next video
        // trigger re-render to load new
        //
        currentVideoUrl.current = videoFile;
        setVideoUrl(videoFile);
      }
    }, THRESH_HOLD_TIMEOUT);
  }, []);

  // nothing is set after the component is gone
  useEffect(
    () => () => {
      wantedUrl.current = undefined;
      clearTimeout(updateTimer.current);
    },
    []
  );

  const setVideoPlayUrlBy = useCallback(
    async (newUrl: string | undefined) => {
      if (wantedUrl.current !== newUrl) {
        clearTimeout(updateTimer.current);
      }
      wantedUrl.current = newUrl;
      // in case onLayout call multiple times
      if (!newUrl || !cacheManager) {
        delayUpdateVideo(undefined);
        return;
      }
      // waits for a starting server, at most 2 seconds
      const playable = await cacheManager.playableUrlFor(newUrl);
      if (wantedUrl.current === newUrl) {
        delayUpdateVideo(playable, newUrl);
      }
    },
    [cacheManager, delayUpdateVideo]
  );

  const removeVideoFromCache = useCallback(
    async (url: string) => {
      if (cacheManager) {
        await cacheManager.removeCachedVideo(url);
        // with no provider nothing was removed, and the video stays
        if (cacheManager.isDefaultContext) {
          return;
        }
        // one still on its way to the screen names the deleted file
        if (url === wantedUrl.current) {
          wantedUrl.current = undefined;
          clearTimeout(updateTimer.current);
        }
        // Clear our local state if this was the current video
        if (url === shownFor.current || url === currentVideoUrl.current) {
          shownFor.current = undefined;
          currentVideoUrl.current = undefined;
          setVideoUrl(undefined);
        }
      }
    },
    [cacheManager]
  );

  return {
    setVideoPlayUrlBy,
    cachedVideoUrl,
    removeVideoFromCache,
  };
};
