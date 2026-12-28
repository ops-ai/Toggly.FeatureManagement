import type { TogglySnapshot } from '@ops-ai/solid-feature-flags-toggly/server';
import {
  Feature,
  TogglyProvider,
  useFeatureFlag,
  useToggly,
} from '@ops-ai/solid-feature-flags-toggly/solid2';

function Dashboard() {
  const flag = useFeatureFlag('dashboard');
  const toggly = useToggly();
  return (
    <Feature feature="dashboard">
      <span>{flag() && toggly.flags().dashboard ? 'enabled' : 'disabled'}</span>
    </Feature>
  );
}

export function App(props: { snapshot: TogglySnapshot }) {
  return (
    <TogglyProvider snapshot={props.snapshot}>
      <Dashboard />
    </TogglyProvider>
  );
}
