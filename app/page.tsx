'use client';

// This is the ONLY import from @ant-design/agentic-ui in this entire project.
// No Lottie component is imported or used anywhere.
// Expectation: the production bundle should NOT contain any Lottie JSON assets.
// Actual: ~16MB of Lottie JSON is pulled into the client bundle via barrel re-export.
import { TaskList } from '@ant-design/agentic-ui';

export default function Home() {
  return (
    <main style={{ padding: 24, fontFamily: 'system-ui' }}>
      <h1>agentic-ui bundle repro</h1>
      <p>
        Only <code>TaskList</code> is imported from{' '}
        <code>@ant-design/agentic-ui</code>. No Lottie components are used.
      </p>
      <TaskList items={[]} />
    </main>
  );
}
