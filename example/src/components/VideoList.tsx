import React, { useRef } from 'react';
import { FlatList, Text, Dimensions, View, StyleSheet } from 'react-native';
import { usePrefetch } from 'react-native-cache-video';
import VideoItem from './VideoItem'; // Assuming VideoItem is in the same directory
// import { mediaJSON } from '../data/videos';
import { mediaJSON } from '../data/streams';

const dimension = Dimensions.get('window');

const styles = StyleSheet.create({
  list: { flex: 1 },
  listContent: { flexGrow: 1 },
  page: { flex: 1, height: dimension.height },
  title: {
    position: 'absolute',
    alignSelf: 'center',
    marginTop: 100,
    color: 'green',
  },
});

export default function VideoList() {
  const videos = mediaJSON?.categories?.[0]?.videos;
  const videoRefs = useRef<any>([]);
  const currentDisplayIndex = useRef(-1);

  // TASK-014 ([[usecases/UC-UsePrefetchHook]]): additive reference wiring —
  // the existing onMomentumScrollEnd-derived pageIndex logic below stays
  // untouched (ux-behavior RULE-02); onViewableItemsChanged/viewabilityConfig
  // are ADDED to the FlatList so usePrefetch can drive proximity prefetching.
  const urls = (videos ?? []).map((video) => video.sources?.[0] ?? '');
  const { onViewableItemsChanged, viewabilityConfig } = usePrefetch(urls);

  return (
    <FlatList
      data={videos}
      contentContainerStyle={styles.listContent}
      style={styles.list}
      pagingEnabled
      keyExtractor={(item) => item.title}
      getItemLayout={(_data, index) => ({
        length: dimension.height,
        offset: dimension.height * index,
        index,
      })}
      onViewableItemsChanged={onViewableItemsChanged}
      viewabilityConfig={viewabilityConfig}
      onMomentumScrollEnd={(event) => {
        const pageIndex = Math.round(
          event.nativeEvent.contentOffset.y / dimension.height
        );
        const prevIndex = currentDisplayIndex.current;

        if (pageIndex > -1) {
          videoRefs.current[pageIndex]?.setDisplay(true);
          currentDisplayIndex.current = pageIndex;
          videoRefs.current[prevIndex]?.setDisplay(false);
        }
        // preparing for list
      }}
      renderItem={({ item, index }) => (
        <View style={styles.page}>
          <VideoItem
            ref={(ref) => {
              videoRefs.current[index] = ref;
            }}
            uri={item.sources[0] ?? ''}
            thumb={item.thumb}
          />
          {/* <View style={{ backgroundColor: 'red', flex: 1 }} /> */}
          <Text style={styles.title}>{item.title}</Text>
        </View>
      )}
    />
  );
}
