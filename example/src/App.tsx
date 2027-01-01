import * as React from 'react';
import { badValuesRequested } from './components/BadValues';
import {
  CoreOnlyScreen,
  coreOnlyRequested,
  type CoreOnlyRun,
} from './components/CoreOnlyPanel';
import { compareRequested, type CompareRun } from './components/Compare';
import { Demo, ListDemo } from './Demo';
import { BadValuesRun } from './runs/BadValuesRun';
import { CompareRunScreen } from './runs/CompareRun';
import { IndexRunScreen, indexRun, type IndexArgs } from './runs/IndexRun';
import { ReleaseRun, releaseRun, type Run } from './runs/ReleaseRun';
import { demoValue } from './runs/common';

type Mode =
  | { kind: 'bad-values' }
  | { kind: 'core-only'; run: CoreOnlyRun }
  | { kind: 'compare'; run: CompareRun }
  | { kind: 'index'; args: IndexArgs }
  | { kind: 'release'; run: Run }
  // `screen` is 'list' or 'local-list'; `source` names the video of the first
  | { kind: 'demo'; screen?: string; source?: string };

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
  if (run) {
    return { kind: 'release', run };
  }
  return {
    kind: 'demo',
    screen: await demoValue('screen'),
    source: await demoValue('source'),
  };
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
  if (mode.kind === 'release') {
    return <ReleaseRun core={mode.run.core} />;
  }
  if (mode.screen === 'list' || mode.screen === 'local-list') {
    return <ListDemo local={mode.screen === 'local-list'} />;
  }
  return <Demo sourceId={mode.source} />;
}
