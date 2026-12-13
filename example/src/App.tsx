import * as React from 'react';
import { badValuesRequested } from './components/BadValues';
import {
  CoreOnlyScreen,
  coreOnlyRequested,
  type CoreOnlyRun,
} from './components/CoreOnlyPanel';
import { compareRequested, type CompareRun } from './components/Compare';
import { Demo } from './Demo';
import { BadValuesRun } from './runs/BadValuesRun';
import { CompareRunScreen } from './runs/CompareRun';
import { IndexRunScreen, indexRun, type IndexArgs } from './runs/IndexRun';
import { ReleaseRun, releaseRun, type Run } from './runs/ReleaseRun';

type Mode =
  | { kind: 'bad-values' }
  | { kind: 'core-only'; run: CoreOnlyRun }
  | { kind: 'compare'; run: CompareRun }
  | { kind: 'index'; args: IndexArgs }
  | { kind: 'release'; run: Run }
  | { kind: 'demo' };

async function modeRequested(): Promise<Mode> {
  if (await badValuesRequested()) {
    return { kind: 'bad-values' };
  }
  const coreOnly = await coreOnlyRequested();
  if (coreOnly) {
    return { kind: 'core-only', run: coreOnly };
  }
  const compare = await compareRequested();
  if (compare) {
    return { kind: 'compare', run: compare };
  }
  const index = await indexRun();
  if (index) {
    return { kind: 'index', args: index };
  }
  const run = await releaseRun();
  return run ? { kind: 'release', run } : { kind: 'demo' };
}

export default function App() {
  const [mode, setMode] = React.useState<Mode>();
  React.useEffect(() => {
    modeRequested().then(setMode, () => setMode({ kind: 'demo' }));
  }, []);
  if (mode === undefined) {
    return null;
  }
  if (mode.kind === 'bad-values') {
    return <BadValuesRun />;
  }
  if (mode.kind === 'core-only') {
    return <CoreOnlyScreen run={mode.run} />;
  }
  if (mode.kind === 'compare') {
    return <CompareRunScreen core={mode.run.core} />;
  }
  if (mode.kind === 'index') {
    return <IndexRunScreen args={mode.args} />;
  }
  return mode.kind === 'release' ? (
    <ReleaseRun core={mode.run.core} />
  ) : (
    <Demo />
  );
}
