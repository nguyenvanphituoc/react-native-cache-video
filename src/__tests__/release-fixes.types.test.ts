/** What `bob build` publishes as types names only files it publishes. */
import * as path from 'path';
import ts from 'typescript';

const ROOT = path.resolve(__dirname, '../..');

it('every relative import of the emitted declarations is emitted too', () => {
  const read = ts.readConfigFile(
    path.join(ROOT, 'tsconfig.build.json'),
    ts.sys.readFile
  );
  const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, ROOT);
  const emitted = new Map<string, string>();
  ts.createProgram(parsed.fileNames, {
    ...parsed.options,
    noEmit: false,
    declaration: true,
    emitDeclarationOnly: true,
    outDir: path.join(ROOT, 'out'),
  }).emit(undefined, (file, text) => emitted.set(file, text));

  const missing: string[] = [];
  emitted.forEach((text, file) => {
    ts.preProcessFile(text, true, true).importedFiles.forEach(
      ({ fileName }) => {
        if (!fileName.startsWith('.')) {
          return;
        }
        const target = path.resolve(path.dirname(file), fileName);
        if (
          !emitted.has(`${target}.d.ts`) &&
          !emitted.has(path.join(target, 'index.d.ts'))
        ) {
          missing.push(`${path.relative(ROOT, file)} -> ${fileName}`);
        }
      }
    );
  });

  expect(emitted.size).toBeGreaterThan(10);
  expect(missing).toEqual([]);
}, 30_000);
