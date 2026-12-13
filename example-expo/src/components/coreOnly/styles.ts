import { Platform, StatusBar, StyleSheet } from 'react-native';

export const styles = StyleSheet.create({
  screen: {
    flex: 1,
    paddingTop: Platform.OS === 'android' ? StatusBar.currentHeight : 0,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
  },
  button: { padding: 6 },
  label: { fontSize: 13, color: '#333' },
  small: { fontSize: 11, color: '#333', paddingHorizontal: 12 },
  banner: {
    fontSize: 13,
    color: '#fff',
    backgroundColor: '#b00020',
    padding: 8,
  },
  video: { height: 160 },
});
