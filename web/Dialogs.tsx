import { lazy } from 'react'
import type { WindowName } from './context.ts'

const Activity = lazy(() => import('./dialogs/Activity.tsx'))
const Trace = lazy(() => import('./dialogs/Trace.tsx'))
const History = lazy(() => import('./dialogs/History.tsx'))
const Agents = lazy(() => import('./dialogs/Agents.tsx'))
const Methods = lazy(() => import('./dialogs/Methods.tsx'))
const Schedules = lazy(() => import('./dialogs/Schedules.tsx'))
const Settings = lazy(() => import('./dialogs/Settings.tsx'))
const Goal = lazy(() => import('./dialogs/Goal.tsx'))
const Rename = lazy(() => import('./dialogs/Rename.tsx'))
const ImportBackup = lazy(() =>
  import('./ImportBackup.tsx').then((module) => ({ default: module.ImportBackup })),
)
const Channels = lazy(() => import('./Channels.tsx').then((module) => ({ default: module.Channels })))
const Connect = lazy(() => import('./Connect.tsx').then((module) => ({ default: module.Connect })))
const Extensions = lazy(() =>
  import('./Extensions.tsx').then((module) => ({ default: module.Extensions })),
)
const Models = lazy(() => import('./Models.tsx').then((module) => ({ default: module.Models })))
const UsagePanel = lazy(() => import('./Usage.tsx').then((module) => ({ default: module.UsagePanel })))

export default function Dialogs({ name }: { name: WindowName }) {
  switch (name) {
    case 'activity':
      return <Activity />
    case 'agents':
      return <Agents />
    case 'methods':
    case 'methodFromTask':
      return <Methods source={name === 'methodFromTask'} />
    case 'trace':
      return <Trace />
    case 'usage':
      return <UsagePanel />
    case 'models':
      return <Models />
    case 'import':
      return <ImportBackup />
    case 'settings':
      return <Settings />
    case 'channels':
      return <Channels />
    case 'extensions':
      return <Extensions />
    case 'archive':
    case 'search':
      return <History archived={name === 'archive'} />
    case 'goal':
      return <Goal />
    case 'schedules':
    case 'newSchedule':
      return <Schedules fresh={name === 'newSchedule'} />
    case 'connect':
      return <Connect />
    case 'rename':
      return <Rename />
  }
}
