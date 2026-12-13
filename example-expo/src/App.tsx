import * as React from 'react';
import {
  CoreOnlyScreen,
  coreOnlyRequested,
  type CoreOnlyRun,
} from './components/CoreOnlyPanel';
import { Demo } from './Demo';
import { IndexRunScreen, indexRun, type IndexArgs } from './runs/IndexRun';
import { ReleaseRun, releaseRun, type Run } from './runs/ReleaseRun';

export default function App() {
  const [run, setRun] = React.useState<Run | null>();
  const [index, setIndex] = React.useState<IndexArgs | null>();
  const [coreOnly, setCoreOnly] = React.useState<CoreOnlyRun | null>();
  React.useEffect(() => {
    coreOnlyRequested().then(setCoreOnly, () => setCoreOnly(null));
    indexRun().then(setIndex, () => setIndex(null));
    releaseRun().then(setRun, () => setRun(null));
  }, []);
  if (run === undefined || index === undefined || coreOnly === undefined) {
    return null;
  }
  if (coreOnly) {
    return <CoreOnlyScreen run={coreOnly} />;
  }
  if (index) {
    return <IndexRunScreen args={index} />;
  }
  return run ? <ReleaseRun core={run.core} /> : <Demo />;
}
