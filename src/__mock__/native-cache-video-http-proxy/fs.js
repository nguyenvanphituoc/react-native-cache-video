/* eslint-env jest, node */
/**
 * The fs* methods of the native module, on the in-memory file system of
 * ../react-native-blob-util.js (the engine; the package itself is no longer a
 * dependency). Results are JSON strings, as the real module's are.
 */

const engine = require('../react-native-blob-util');

const notFound = (message) =>
  Object.assign(new Error(message), { code: 'FS_NOT_FOUND' });

const methods = {
  fsDirs: jest.fn(() =>
    JSON.stringify({
      cache: engine.fs.dirs.CacheDir,
      document: engine.fs.dirs.DocumentDir,
    })
  ),

  fsStat: jest.fn(async (path) => {
    try {
      return JSON.stringify(await engine.fs.stat(path));
    } catch (error) {
      throw notFound(error.message);
    }
  }),

  fsList: jest.fn(async (path) => JSON.stringify(await engine.fs.lstat(path))),

  fsMkdir: jest.fn(async (path) => {
    await engine.fs.mkdir(path);
  }),

  fsRemove: jest.fn(async (path) => {
    await engine.fs.unlink(path);
  }),

  fsMove: jest.fn(async (from, to) => {
    try {
      await engine.fs.mv(from, to);
    } catch (error) {
      throw notFound(error.message);
    }
  }),

  fsCopy: jest.fn(async (from, to) => {
    try {
      await engine.fs.cp(from, to);
    } catch (error) {
      throw notFound(error.message);
    }
  }),

  fsRead: jest.fn(async (path, encoding) => {
    try {
      return await engine.fs.readFile(path, encoding);
    } catch (error) {
      throw notFound(error.message);
    }
  }),

  fsWrite: jest.fn(async (path, content, encoding) => {
    await engine.fs.writeFile(path, content, encoding);
  }),
};

module.exports = methods;
