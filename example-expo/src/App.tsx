import * as React from 'react';
import {
  CoreOnlyScreen,
  coreOnlyRequested,
  type CoreOnlyRun,
} from './components/CoreOnlyPanel';
import { Demo } from './Demo';
import { IndexRunScreen, indexRun, type IndexArgs } from './runs/IndexRun';
import { ReleaseRun, releaseRun, type Run } from './runs/ReleaseRun';
import { demoValue } from './runs/common';

export default function App() {
  const [run, setRun] = React.useState<Run | null>();
  const [index, setIndex] = React.useState<IndexArgs | null>();
  const [coreOnly, setCoreOnly] = React.useState<CoreOnlyRun | null>();
  // the video of the first screen, when the app was launched with one
  const [source, setSource] = React.useState<string | null>();
  React.useEffect(() => {
    coreOnlyRequested().then(setCoreOnly, () => setCoreOnly(null));
    indexRun().then(setIndex, () => setIndex(null));
    releaseRun().then(setRun, () => setRun(null));
    demoValue('source').then(
      (id) => setSource(id ?? null),
      () => setSource(null)
    );
  }, []);
  const read = [run, index, coreOnly, source];
  if (read.includes(undefined)) {
    return null;
  }
  if (coreOnly) {
    return <CoreOnlyScreen run={coreOnly} />;
  }
  if (index) {
    return <IndexRunScreen args={index} />;
  }
  return run ? (
    <ReleaseRun core={run.core} />
  ) : (
    <Demo sourceId={source ?? undefined} />
  );
}
