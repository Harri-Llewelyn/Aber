/**
 * axe over each shared component a page builds on, as it renders with the props its pages give it:
 * the names, roles, labels and ARIA it puts in the page. The whole document is read, since a tooltip
 * or a popover is drawn outside the component. A component with violations not fixed yet names them
 * in src/test/axe.js (KNOWN_VIOLATIONS). Each page's own test is the next step.
 */
import React, { useState } from 'react'
import { render, screen, fireEvent } from '@testing-library/react'
import { describe, it, expect, vi } from 'vitest'
import { expectNoAxeViolations } from '../test/axe'
import { ActionButton } from '../components/common/ActionButton'
import { AlertKey } from '../components/common/AlertKey'
import { ApplyResults } from '../components/common/ApplyResults'
import { ArchivedBadge, Badge } from '../components/common/Badge'
import { Callout } from '../components/common/Callout'
import { CardHeading } from '../components/common/CardHeading'
import { ClearFilters } from '../components/common/ClearFilters'
import { ContextPanel } from '../components/common/ContextPanel'
import { CopyField } from '../components/common/CopyField'
import { CredentialField, useCredential } from '../components/common/CredentialField'
import CopyableId from '../components/common/CopyableId'
import { DerivedTag } from '../components/common/DerivedTag'
import { DisclosureButton } from '../components/common/DisclosureButton'
import { DropZone } from '../components/common/DropZone'
import { EmptyState } from '../components/common/EmptyState'
import { ExpandAllToggle } from '../components/common/ExpandAllToggle'
import { ExpandButton } from '../components/common/ExpandButton'
import { FieldError } from '../components/common/FieldError'
import { FilterCheck, FilterList } from '../components/common/FilterChecklist'
import { FiltersPopover } from '../components/common/FiltersPopover'
import { FormProblem } from '../components/common/FormProblem'
import { GroupHeading } from '../components/common/GroupHeading'
import { HelpTip } from '../components/common/HelpTip'
import { HoldToReveal } from '../components/common/HoldToReveal'
import { IconRefreshCw } from '../components/common/Icons'
import { ListFoot } from '../components/common/ListFoot'
import { LocationPicker } from '../components/common/LocationPicker'
import { LoadingState } from '../components/common/LoadingState'
import { Modal } from '../components/common/Modal'
import { NotObserved } from '../components/common/NotObserved'
import { OverflowText } from '../components/common/OverflowText'
import { PersonName } from '../components/common/PersonName'
import { RecordChip } from '../components/common/RecordChip'
import { RefreshButton } from '../components/common/RefreshButton'
import { ReplayLanesCheck } from '../components/common/ReplayLanesCheck'
import { RequiredMark } from '../components/common/RequiredMark'
import { RouteLink } from '../components/common/RouteLink'
import { SaveDiscard } from '../components/common/SaveDiscard'
import { SearchInput } from '../components/common/SearchInput'
import { SegmentedControl } from '../components/common/SegmentedControl'
import { SortHeader } from '../components/common/SortHeader'
import { StaticField, StaticFields } from '../components/common/StaticField'
import { StatusBadge } from '../components/common/StatusBadge'
import { SummaryCard, SummaryCards } from '../components/common/SummaryCard'
import { TabStrip } from '../components/common/TabStrip'
import { TagList } from '../components/common/TagList'
import { TimeWindowControl } from '../components/common/TimeWindowControl'
import { TipButton } from '../components/common/TipButton'
import { Tooltip } from '../components/common/Tooltip'
import { TypedGate, useTypedGate } from '../components/common/TypedGate'
import { HISTORY_REFRESH_EVERY } from '../utils/history'
import { parseAutomationsYaml } from '../utils/automationYaml'
import { ALL_TIME, TIME_PRESETS } from '../utils/timeWindow'

const noop = () => {}
const sort = { column: 'name', descending: false, toggle: noop }

function Window() {
  const [win, setWin] = useState(ALL_TIME)
  return <TimeWindowControl value={win} onChange={setWin} ranges={TIME_PRESETS} allTime />
}

function Credential() {
  const credential = useCredential({ stored: true, write: async () => {}, label: 'the secret access key' })
  return <CredentialField id="key" credential={credential} consequence="If the new one is wrong, the next copy fails." />
}

function Gate() {
  const gate = useTypedGate('Line 1 Gateway')
  return <TypedGate gate={gate} />
}

function Strip() {
  const [tab, setTab] = useState('registered')
  return (
    <TabStrip ariaLabel="Device lists" value={tab} onChange={setTab} hrefFor={id => `/devices?tab=${id}`}
      tabs={[{ id: 'registered', label: 'Registered' }, { id: 'quarantine', label: 'Quarantine' }, { id: 'replay', label: 'Replay' }]} />
  )
}

function Segments() {
  const [span, setSpan] = useState('day')
  return (
    <SegmentedControl label="Span" value={span} onChange={setSpan}
      options={[{ id: 'day', label: 'Day' }, { id: 'week', label: 'Week' }, { id: 'month', label: 'Month', unavailable: 'Longer than the export allows.' }]} />
  )
}

/** Each component, as one of its pages renders it. */
const CASES = {
  ActionButton: () => (
    <>
      <ActionButton onClick={noop}>Save Changes</ActionButton>
      <ActionButton permitted={false} deniedTitle="Needs Administrator or Shopfloor Manager" onClick={noop}>Archive Device</ActionButton>
    </>
  ),
  AlertKey: () => <AlertKey count={2} to="/alerts" />,
  ApplyResults: () => (
    <ApplyResults parsed={parseAutomationsYaml('- name: A/RATE\n  kind: counter_rate\n')} label="What each would become"
      nameOf={r => r.name} noteOf={() => null}
      results={[
        { index: 1, name: 'A/OTHER', status: 'unchanged', reasons: [], changes: [], before: {}, after: {} },
        { index: 0, name: 'A/RATE', status: 'changed', reasons: [], changes: ['description'], before: { description: 'Parts an hour' }, after: { description: null } },
      ]} />
  ),
  Badge: () => <><Badge tone="warning">NO BIRTH</Badge><ArchivedBadge /></>,
  Callout: () => <Callout tone="warning" title="Nothing recorded">The device sent nothing during the window.</Callout>,
  CardHeading: () => <CardHeading title="Devices" description="Every device admitted to Aber." />,
  ClearFilters: () => <ClearFilters count={2} onClear={noop} />,
  ContextPanel: () => (
    <ContextPanel open type="DEVICE" title="Simulated_CNC_01" onClose={noop}
      fields={[{ label: 'Device UUID', value: '3f1c2a90-0000-4000-8000-000000000001', mono: true }, { label: 'Status', value: 'Online' }]}
      actions={[{ label: 'Edit Details', primary: true, onClick: noop }, { label: 'View in History', onClick: noop }]} />
  ),
  CopyField: () => <CopyField id="url" label="Broker URL" value="mqtts://broker.aber.local:8883" hint="The gateway connects here." />,
  CopyableId: () => <CopyableId value="gwy120000000000400080000" label="Sparkplug ID" />,
  CredentialField: Credential,
  DerivedTag: () => <DerivedTag />,
  DisclosureButton: () => (
    <>
      <DisclosureButton open={false} onToggle={noop} controls="more" label="Show details" />
      <div id="more" hidden>Details</div>
    </>
  ),
  DropZone: () => (
    <DropZone label="Capture File" prompt="Drop a file here, or click to choose one" hint="A .json file, up to 50 MiB"
      accept=".json,application/json" kinds="a .json file" onFile={noop} />
  ),
  EmptyState: () => <EmptyState message="No devices yet." />,
  ExpandAllToggle: () => <ExpandAllToggle anyOpen={false} onExpandAll={noop} onCollapseAll={noop} />,
  ExpandButton: () => <ExpandButton name="Area 1" onClick={noop} />,
  FieldError: () => (
    <>
      <label htmlFor="name">Name</label>
      <input id="name" aria-invalid="true" aria-describedby="name-error" defaultValue="" />
      <FieldError id="name-error" error="Name is required." />
    </>
  ),
  FilterChecklist: () => (
    <>
      <FilterList label="Lifecycle" plural="lifecycles" value={['active']} onChange={noop}
        options={[{ value: 'active', label: 'Active' }, { value: 'archived', label: 'Archived' }]} />
      <FilterCheck label="Show deleted entities" checked={false} onChange={noop} count={2} />
    </>
  ),
  FormProblem: () => <FormProblem problem="Name is missing." />,
  GroupHeading: () => (
    <>
      <GroupHeading open onToggle={noop} label="Machining" count={3} controls="group-1" />
      <ul id="group-1"><li>CNC 1</li></ul>
    </>
  ),
  HelpTip: () => <HelpTip text="What the gateway reports about itself." label="What these are" />,
  HoldToReveal: () => <HoldToReveal revealed={false} onChange={noop} />,
  ListFoot: () => <ListFoot shown={30} total={120} onMore={noop} noun="device" />,
  LoadingState: () => <LoadingState label="Loading devices" />,
  LocationPicker: () => (
    <LocationPicker idPrefix="t" form={{ location_scope: 'cell', area_id: '', cell_id: '' }} onChange={noop}
      areas={[{ area_id: 'area-a', area_name: 'North Shop' }]}
      cells={[{ cell_id: 'cell-1', cell_name: 'Bay 1', area_id: 'area-a' }]} />
  ),
  Modal: () => <Modal title="Rename Area" onClose={noop}><p>The area keeps its cells.</p></Modal>,
  NotObserved: () => <NotObserved />,
  OverflowText: () => <OverflowText>A name long enough to be cut at a narrow width</OverflowText>,
  PersonName: () => <PersonName name="Ann Jones" email="ann@aber.local" />,
  RecordChip: () => <RecordChip kind="devices" to="/devices?search=dev-1" name="CNC Spindle" note="Recorded as dev27." />,
  RefreshButton: () => <RefreshButton onRefresh={noop} every={30} onEveryChange={noop} choices={HISTORY_REFRESH_EVERY} />,
  ReplayLanesCheck: () => <ReplayLanesCheck checked={false} onChange={noop} count={2} />,
  RequiredMark: () => <label htmlFor="r">Name <RequiredMark /><input id="r" /></label>,
  RouteLink: () => <RouteLink to="/devices">Devices</RouteLink>,
  SaveDiscard: () => <SaveDiscard dirty onSave={noop} onDiscard={noop} />,
  SearchInput: () => <SearchInput value="" onChange={noop} placeholder="Search devices" ariaLabel="Search devices" />,
  SegmentedControl: Segments,
  SortHeader: () => (
    <table>
      <thead><tr><SortHeader sort={sort} column="name" title="The name people see">Name</SortHeader></tr></thead>
      <tbody><tr><td>CNC 1</td></tr></tbody>
    </table>
  ),
  StaticField: () => (
    <StaticFields>
      <StaticField label="Sparkplug ID" value="gwy120000000000400080000" mono copyable />
      <StaticField label="Description" value={null} />
    </StaticFields>
  ),
  StatusBadge: () => <StatusBadge status="ONLINE" />,
  SummaryCard: () => (
    <SummaryCards label="Backup summary">
      <SummaryCard title="Last Backup" value="2 hours ago" />
      <SummaryCard title="Stored" value={12} unit="GB" flagged state="warning" />
    </SummaryCards>
  ),
  TabStrip: Strip,
  TagList: () => <TagList tags={[{ key: 'a', content: 'Temperature', title: 'Temperature', className: 'tag' }]} />,
  TimeWindowControl: Window,
  TipButton: () => <TipButton label="Refresh" tip="Reads the list again." onClick={noop}><IconRefreshCw size={14} /></TipButton>,
  Tooltip: () => <Tooltip text="Reads the list again."><button type="button">Refresh</button></Tooltip>,
  TypedGate: Gate,
}

describe('the helper', () => {
  it('fails a render axe finds a violation in, naming the rule', async () => {
    // eslint-disable-next-line jsx-a11y/alt-text -- the missing alt is the violation the helper must find
    const { baseElement } = render(<><img src="plan.png" /><button type="button" /></>)
    await expect(expectNoAxeViolations(baseElement, 'Fixture')).rejects.toThrow(/^axe finds in Fixture:\nbutton-name: .*\nimage-alt: /)
  })
})

describe('axe finds nothing new in a shared component', () => {
  for (const [name, Case] of Object.entries(CASES)) {
    it(name, async () => {
      const { baseElement } = render(<Case />)
      await expectNoAxeViolations(baseElement, name)
    })
  }

  it('ContextPanel, closed', async () => {
    const { baseElement } = render(
      <ContextPanel open={false} type="DEVICE" title="Simulated_CNC_01" onClose={noop}
        fields={[{ label: 'Device UUID', value: '3f1c2a90-0000-4000-8000-000000000001', mono: true }]}
        actions={[{ label: 'Edit Details', primary: true, onClick: noop }]} />
    )
    await expectNoAxeViolations(baseElement, 'ContextPanel')
  })

  it('FiltersPopover, open', async () => {
    const { baseElement } = render(
      <FiltersPopover activeCount={1} onClear={noop}>
        <FilterList label="Status" plural="statuses" value={['ONLINE']} onChange={noop}
          options={[{ value: 'ONLINE', label: 'Online' }, { value: 'OFFLINE', label: 'Offline' }]} />
      </FiltersPopover>
    )
    fireEvent.click(screen.getByRole('button', { name: /^Filters/ }))
    await screen.findByRole('checkbox', { name: /Online/ })
    await expectNoAxeViolations(baseElement, 'FiltersPopover')
  })

  it('Tooltip, shown on focus', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const { baseElement } = render(<Tooltip text="Reads the list again."><button type="button">Refresh</button></Tooltip>)
      fireEvent.focus(screen.getByRole('button', { name: 'Refresh' }))
      await screen.findByRole('tooltip')
      await expectNoAxeViolations(baseElement, 'Tooltip')
    } finally {
      vi.useRealTimers()
    }
  })
})
