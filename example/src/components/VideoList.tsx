import * as React from 'react';
import { FlatList, Text, Dimensions, View, StyleSheet } from 'react-native';
import { usePrefetch } from 'react-native-cache-video';
import VideoItem from './VideoItem';
import { mediaJSON, type ListVideo } from '../data/streams';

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

const PUBLIC_VIDEOS: ListVideo[] = mediaJSON.categories[0]?.videos ?? [];

export default function VideoList({
  videos = PUBLIC_VIDEOS,
}: {
  videos?: ListVideo[];
}) {
  // one array while `videos` is the same: the list refuses a new viewability
  // handler, and `usePrefetch` makes one for every new array
  const urls = React.useMemo(
    () => videos.map((video) => video.sources[0] ?? ''),
    [videos]
  );
  // warms the rows around the visible one, which alone plays
  const { currentIndex, onViewableItemsChanged, viewabilityConfig } =
    usePrefetch(urls);

  return (
    <FlatList
      data={videos}
      extraData={currentIndex}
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
      renderItem={({ item, index }) => (
        <View style={styles.page}>
          <VideoItem
            uri={item.sources[0] ?? ''}
            thumb={item.thumb}
            active={index === currentIndex}
          />
          <Text style={styles.title}>{item.title}</Text>
        </View>
      )}
    />
  );
}
