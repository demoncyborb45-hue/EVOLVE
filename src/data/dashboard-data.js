export const dashboardData = {
  navigation: [
    { label: 'Dashboard', icon: 'dashboard', target: 'dashboard' },
    { label: 'Focus', icon: 'focus', target: 'focus' },
    { label: 'Tasks', icon: 'tasks', target: 'tasks' },
    { label: 'Monthly goals', icon: 'goals', target: 'goals' },
    { label: 'Analytics', icon: 'analytics', target: 'analytics' },
    { label: 'Settings', icon: 'settings', target: 'settings' },
  ],
  metrics: [
    {
      key: 'focus',
      label: "Today's focus time",
      icon: 'focus',
      tone: 'mint',
    },
    {
      key: 'tasks',
      label: 'Tasks completed',
      icon: 'tasks',
      tone: 'lime',
    },
    {
      key: 'streak',
      label: 'Current streak',
      icon: 'streak',
      tone: 'amber',
    },
    {
      key: 'score',
      label: 'Productivity score',
      icon: 'analytics',
      tone: 'violet',
    },
  ],
}
