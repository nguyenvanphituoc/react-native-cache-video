import { getExtensionIfNeed } from '../Utils/util';
import type { Encoding, FileStat } from '../types/transport';
import { CacheVideoHttpProxy } from './nativeProxy';

// The native file system of this library (spec: NativeCacheVideoHttpProxy.ts).
// Before 0.8 it was react-native-blob-util; the folders are the same two, so a
// cache written by an earlier version is found where it was left.
let nativeDirs: { cache: string; document: string } | undefined;

function dirs() {
  return (nativeDirs ??= JSON.parse(CacheVideoHttpProxy.fsDirs()));
}

const FSManager = {
  get dirs() {
    return { CacheDir: dirs().cache, DocumentDir: dirs().document };
  },
  mkdir: (path: string) => CacheVideoHttpProxy.fsMkdir(path),
  unlink: (path: string) => CacheVideoHttpProxy.fsRemove(path),
  mv: (from: string, to: string) => CacheVideoHttpProxy.fsMove(from, to),
  cp: (from: string, to: string) => CacheVideoHttpProxy.fsCopy(from, to),
  readFile: (path: string, encoding: Encoding) =>
    CacheVideoHttpProxy.fsRead(path, encoding),
  writeFile: (path: string, content: string, encoding: Encoding) =>
    CacheVideoHttpProxy.fsWrite(path, content, encoding),
  stat: async (path: string): Promise<FileStat> =>
    JSON.parse(await CacheVideoHttpProxy.fsStat(path)),
  lstat: async (path: string): Promise<FileStat[]> =>
    JSON.parse(await CacheVideoHttpProxy.fsList(path)),
};
//
export enum FileBucket {
  cache = 'react-native-cache-video/',
}

// Temp-suffix naming convention for not-yet-verified downloads (issue #5).
// A download lands at `<finalCachePath>.part` and is renamed to the final
// path only after size verification passes — so the suffix itself is the
// cross-restart "unverified" marker: any file carrying it is a partial by
// definition and must never be served or re-registered.
export const TEMP_FILE_SUFFIX = '.part';

export function tempCachePathFor(finalCachePath: string): string {
  return `${finalCachePath}${TEMP_FILE_SUFFIX}`;
}

export function isTempCachePath(filePath: string): boolean {
  return filePath.endsWith(TEMP_FILE_SUFFIX);
}

export class FileSystemManager {
  private static _instance: FileSystemManager;

  // support only one track
  constructor() {
    this.configuration();
    //
    this.getBucketFolder.bind(this);
    this.forEachBucket.bind(this);
    this.containInBucket.bind(this);
    this.configuration.bind(this);
    this.clearDirectory.bind(this);
    this.clearBucket.bind(this);
    // this.readDir.bind(this);
    // cache section
    this.read = this.read.bind(this);
    this.write = this.write.bind(this);
    this.copyfile.bind(this);
    this.unlinkFile.bind(this);
    this.getStatistic.bind(this);
    //
  }

  static get shared() {
    return this._instance || (this._instance = new this());
  }

  getBucketFolder(bucket?: FileBucket) {
    let cacheFolder = FSManager.dirs.CacheDir;
    let documentFolder = FSManager.dirs.DocumentDir;
    let delimiter = '/';

    // if (tempFolder[tempFolder.length - 1] !== delimiter) {
    //   tempFolder = tempFolder + delimiter;
    // }
    if (cacheFolder[cacheFolder.length - 1] !== delimiter) {
      cacheFolder = cacheFolder + delimiter;
    }
    if (documentFolder[documentFolder.length - 1] !== delimiter) {
      documentFolder = documentFolder + delimiter;
    }

    switch (bucket) {
      case FileBucket.cache:
        return `${cacheFolder}${bucket}`;
      default:
        return cacheFolder;
    }
  }

  forEachBucket(callBack: (directory: string) => void) {
    const buckets = [FileBucket.cache];
    const workingFolder = buckets.map((type) => this.getBucketFolder(type));

    workingFolder.forEach(callBack);
  }

  containInBucket(fileUri: string) {
    let isContain = false;
    this.forEachBucket((directory) => {
      isContain = isContain || fileUri.includes(directory);
    });

    return isContain;
  }

  async configuration() {
    // fsMkdir resolves when the folder is already there
    this.forEachBucket((directory) => {
      FSManager.mkdir(directory).catch(() => {});
    });
  }

  async clearDirectory(bucket: string) {
    await FSManager.unlink(bucket);
    await FSManager.mkdir(bucket);
  }

  async clearBucket(bucket: FileBucket) {
    const bucketFolder = this.getBucketFolder(bucket);
    await this.clearDirectory(bucketFolder);
  }

  // async readDir(dir: string) {
  //   const files = await FileSystemManager.readDir(dir);
  //   return files;
  // }

  async copyfile(fromPath: string, toBucket: FileBucket) {
    if (fromPath) {
      const fileExtension = getExtensionIfNeed(fromPath, null);
      const timestamp = new Date().getTime();
      const folderUrl = this.getBucketFolder(toBucket);

      const fileName = `file_${timestamp}.${fileExtension}`;
      const desUrl = `${folderUrl}${fileName}`;

      await FSManager.cp(fromPath, desUrl);
      await this.unlinkFile(fromPath);
      //

      return 'file://' + desUrl;
    }

    return fromPath;
  }

  // Atomic promote: `fsMove` is one rename, so — unlike `copyfile` (cp +
  // unlink) — a crash mid-call can never leave a half-written file at the
  // destination. It replaces what is at `toPath`: a re-ingest of an already
  // cached playlist/segment/asset promotes over the old file (BUG-6, where
  // blob-util's mv failed on an existing destination, cannot happen here).
  // Callers that need eviction-safety (verifyAndPromote's generation check)
  // gate the call on that check BEFORE reaching here.
  async moveFile(fromPath: string, toPath: string): Promise<void> {
    await FSManager.mv(fromPath, toPath);
  }

  async unlinkFile(fromPath?: string) {
    if (fromPath) {
      await FSManager.unlink(fromPath);
    }
  }

  async getStatistic(fromUrl?: string) {
    if (fromUrl) {
      const stat = await FSManager.stat(fromUrl);
      return stat;
    }
    return {} as FileStat;
  }

  async getStatisticList(directory?: string) {
    if (directory) {
      const lstat = await FSManager.lstat(directory);
      return lstat;
    }
    return [] as FileStat[];
  }

  // TASK-004 (AssetRegistryRepository#sweepOrphans): one-time, PREFIX-SCOPED
  // sweep of everything under `cachePrefix` — RH5 explicitly rules out a
  // full-disk scan, so this only ever lists the single cache bucket folder
  // (never recurses above it). Called exactly once, right after a v1
  // (untagged) registry is discarded, when the fresh v2 registry is still
  // empty — so every file found here has no v2 entry to answer for by
  // construction; a per-file unlink failure (already gone) is swallowed, not
  // an error (contract: "ignored, continues sweeping remaining candidates").
  async sweepOrphans(
    cachePrefix: string
  ): Promise<{ swept: string[]; bytesReclaimed: number }> {
    const files = await this.getStatisticList(cachePrefix);
    const swept: string[] = [];
    let bytesReclaimed = 0;

    for (const file of files) {
      if (file.type !== 'file') {
        continue;
      }
      const size = Number(file.size) || 0;
      try {
        await this.unlinkFile(file.path);
        swept.push(file.path);
        bytesReclaimed += size;
      } catch (error) {
        // already gone — not an error, keep sweeping the rest
      }
    }

    return { swept, bytesReclaimed };
  }

  async existsFile(forFile: string): Promise<boolean> {
    // let key = cacheKey(forKey, folder);
    // check exist and ignore timestamp path
    // key format: /cache/prefix-fileName-timestamp.ext
    // code below will check the file exist or not
    try {
      const stats = await FSManager.stat(forFile);
      if (stats.type === 'file') {
        return true;
      }
    } catch (error) {
      // It should be false too
      // failed to stat path because it does not exist or it is not a folder
      // console.debug(
      //   'react-native-cache-video.fileProvider.existsFile: ',
      //   error
      // );
      return false;
    }

    return false;
  }

  async read(
    resourceURL: string,
    format: Encoding = 'base64'
  ): Promise<string> {
    try {
      if (await this.existsFile(resourceURL)) {
        const content = await FSManager.readFile(resourceURL, format);
        return content;
      }

      return '';
    } catch (error) {
      throw error;
    }
  }

  // The callback only ever received the whole file, so it is read in one call.
  // The native stream pauses between its 4 KB chunks, which made a cached
  // segment take longer to serve than the player is willing to wait.
  // `_bufferSize` is kept so existing callers still compile.
  async readStream(
    resourceURL: string,
    callback: (data: string, error?: Error) => void,
    format: Encoding = 'base64',
    _bufferSize: number = 4095
  ) {
    let data: string;
    try {
      if (!(await this.existsFile(resourceURL))) {
        callback('', new Error('File not exist'));
        return;
      }
      data = await FSManager.readFile(resourceURL, format);
    } catch (error: any) {
      callback('', error);
      return;
    }
    callback(data);
  }

  async write(
    resourceURL: string,
    content: string,
    format: Encoding = 'base64'
  ): Promise<void> {
    // write if needed
    // case 1: file not exist
    // case 2: file exist but overwrite because expired
    try {
      await FSManager.writeFile(resourceURL, content, format);
    } catch (error) {
      throw error;
    }
  }
}
