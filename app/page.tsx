'use client';

// Subpath import (requires @ant-design/agentic-ui >= 2.31.3 with exports field).
// Completely bypasses the root barrel, so consumers pay only for what they use.
import { TaskList } from '@ant-design/agentic-ui/TaskList';

export default function Home() {
  return (
    <main style={{ padding: 24, fontFamily: 'system-ui' }}>
      <h1>agentic-ui bundle repro</h1>
      <p>
        Only <code>TaskList</code> is imported from{' '}
        <code>@ant-design/agentic-ui/TaskList</code> (subpath). No other
        components are used.
      </p>
      <TaskList items={[]} />
    </main>
  );
}
