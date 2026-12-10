# Automations: the file format and its rules

An automation is a rule that watches a reading and raises an alert: when this device's metric is
above 80 for five minutes, raise a warning. This page is the reference for the file a person writes
or uploads, for the people who build the Automations page, the editor and anything that calls the
API. It says what the file may hold, what the database does with it, and what happens to an
automation when a device goes.

The rows in the platform database are the record. The YAML is how a person sees and moves them: it
is rendered from the rows and parsed back on save, and it is never stored.

To write one, open the Automations page and read [its help](../help/pages/automations.md). The page
and its editor are described in [`frontend/README.md`](../frontend/README.md#automations-and-its-editor).

## An example

```yaml
- id: lathe-3-spindle-hot
  alias: Lathe 3 spindle bearing hot
  description: Bearing above 80 °C for five minutes. Check the coolant feed first.
  enabled: true
  triggers:
    - trigger: threshold
      device: 3f1c9a6e-2b4d-4e8a-9c71-5d0e8f2a4b13
      metric: Spindle/BEARING_TEMPERATURE
      above: 80
      for: 5m
  actions:
    - action: alert
      severity: warning
```

The keys follow Home Assistant's automations, so someone who knows them can read a file at a glance.
Aber takes a closed set of them. Anything else is refused, never ignored.

## The JSON Schema

The dashboard serves the schema at `/json-schema/automations.schema.json`. It is the file
[`frontend/public/json-schema/automations.schema.json`](../frontend/public/json-schema/automations.schema.json).
It describes exactly the keys on this page, with a description on each, so an editor can complete
a key and explain it when it is hovered. Each trigger, condition and action type is a definition of
its own, titled with its name, and its list's items are a `oneOf` of them.

To use it in VS Code's YAML extension, start the file with a comment:

```yaml
# yaml-language-server: $schema=https://<your dashboard address>/json-schema/automations.schema.json
```

The schema is a convenience. The database is the authority, and it checks more: that each device
and metric exists, and that no `id` is used twice in a file. A test holds the two together over
the files in [`supabase/automations-fixtures/`](../supabase/automations-fixtures/): one document
and one reason each.

## The keys

### An automation

A file is a list of automations. Each is a set of these keys.

| Key | Required | What it is |
| :--- | :--- | :--- |
| `id` | Yes | The automation's fixed name: 1 to 64 lowercase letters, digits, hyphens or underscores, starting with a letter or a digit. A file with the same `id` updates that automation. |
| `alias` | Yes | The name the list shows: 1 to 120 characters, with no space at either end. |
| `description` | No | What it is for, up to 1,000 characters. The file keeps no comments, so words go here. |
| `enabled` | No | `true` or `false`. True when left out. An enabled automation needs a trigger. |
| `use_blueprint` | One of the two | The [blueprint](#blueprints) it is made from, and the inputs it gives: in place of `triggers`, `conditions` and `actions`, which are the blueprint's. |
| `triggers` | One of the two | What starts it: a list of at most 100 triggers. Any one fires it. |
| `conditions` | No | Checks made when a trigger fires. This release has no condition types, so leave it out or empty. |
| `actions` | One of the two | What it does: a list of exactly one `alert` action. |

An automation is written whole, with `triggers` and `actions`, or made from a blueprint, with
`use_blueprint` and none of the three lists. A file may hold both kinds.

### The `threshold` trigger

It fires when the latest value of a metric on a device is above, or below, a number, and has stayed
so for `for`. It compares the last value known: a reading that does not arrive neither starts it
nor clears it.

| Key | Required | What it is |
| :--- | :--- | :--- |
| `trigger` | Yes | The type: `threshold`. |
| `device` | Yes | One device id, or a list of 1 to 500. Each device in a list is evaluated, and fires, on its own. |
| `metric` | Yes | The metric's catalogue name, such as `Spindle/BEARING_TEMPERATURE`. |
| `above` | One of the two | Fires while the value is greater than this number. |
| `below` | One of the two | Fires while the value is less than this number. |
| `for` | No | How long the breach must hold before it fires: a whole number and `s`, `m` or `h`, such as `30s`, `5m` or `1h`, up to 999 of one unit. `0s` when left out. |

Things to know:

- **Devices are named by id.** Device names are not unique. The id is on the Devices page, and the
  editor completes a typed name into its id. The file the page renders writes the device's name and
  place in a comment beside each id.
- **The metric is a number in the metric catalogue.** A text or flag metric has no threshold to
  compare with. A [derived metric](#a-threshold-on-a-derived-metric) works too.
- **A device that has not reported the metric is a warning, not a refusal.** A device has reported a
  metric when a birth of it declared the metric or the historian holds a reading of it. One that has
  not, such as a machine added before it is commissioned, is warned of on the device's own line,
  "Lathe 3 has not reported Coolant/Temp.", and the automation is saved: it watches the metric from its
  first reading. A device that has never connected is warned of too, and when the historian cannot be
  read it is the only one. Until the device reports, the automation's drawer says the same in a
  warning at its top, the device a link to it, and its Applies To list marks the device "not reporting
  it".
- **Give `above` or `below`, not both.** A number, with no unit. The value is in the metric's
  catalogue unit, which the editor shows.
- **A hold is judged at each evaluation.** A `for` shorter than the evaluation interval fires at
  the next evaluation that finds the breach that old. [How an automation is evaluated](#how-an-automation-is-evaluated)
  says how often that is.

### A threshold on a derived metric

A derived metric is computed, so no device publishes it and it has no latest reading. A threshold on
one is judged against its **current value**, by one rule for each kind:

| Kind | The value judged |
| :--- | :--- |
| Counter rate | The rate per hour **over the last hour**: the 60 minutes ending at the last whole minute. |
| Time in state | The share of the **last hour** spent in the states, from 0 to 1. |
| Sum or difference | The sum **at the last whole minute**. |

The Devices drawer shows the same number, with the window in words. A time in state is shown as a percentage there and in History, and is a fraction wherever it is data: the API, an alert's `values` and a threshold.

A device has the derived metrics its [schemas](device-schemas.md) name. So a threshold on one that none of
the device's schemas names is refused, on the device's own line. The reason names the schemas, or says the
device has none.

- **What an automation watches already stays.** A schema may stop naming a derived metric later, and the
  automation goes on as it was. The editor marks the device with a warning. A file that an export wrote
  still applies.
- **A replay lane has its original's derived metrics.**

- **Why an hour.** A rate from one minute swings between 0 and sixty times the count, and one
  minute's share is 0 or 1. An hour is what "parts per hour" and "uptime" mean.
- **A counter that stops counting reads 0 per hour.** A `below` threshold on a rate fires for a machine
  that stops, and for one that stops reporting. A device that reports only some of a definition's inputs
  has no value, so it never fires.
- **`for` and the hold work as for any metric.** Each run judges the current value again. The alert
  says the window: "Controller/PARTS_PER_HOUR is 4.2 over the last hour, below 5".
- **A draft can be [tried against history](#trying-a-draft-against-history).** Each past minute is
  judged by the same rule, from the inputs' minutes.
- **A time in state's threshold is a fraction from 0 to 1.** The dashboard shows the value as a
  percentage, but the file holds the fraction: `below: 0.9` is 90%. An alert on one reads
  "Press 1: Controller/UPTIME is 42% over the last hour, below 90% for 10m".
- **Time in state is resolved to the minute.** A counter that resets and passes its old value inside one
  minute is under-counted by that old value.

### The `stopped_reporting` trigger

It fires when a metric a device declared has sent nothing for a while and the device has gone on
reporting: a failed sensor on a working machine, which otherwise shows as a flat line nobody looks
at. It watches devices that are online and have a schema attached, so a device nobody has modelled
is never judged.

| Key | Required | What it is |
| :--- | :--- | :--- |
| `trigger` | Yes | The type: `stopped_reporting`. |
| `device` | No | One device id, or a list of 1 to 500, each judged only while it is online and has a schema attached. Left out, every such device, including those added later. |
| `metric` | No | One metric's catalogue name. Left out, every metric each device declared at its last birth. Not a derived metric: no device sends one. |
| `intervals` | No | How many of the device's intervals a metric may send nothing for: a whole number from 2 to 100. `3` when left out. |

```yaml
- id: a-metric-has-stopped
  alias: A metric has stopped
  description: A declared metric sent nothing for three of its device's intervals. Check the sensor.
  triggers:
    - trigger: stopped_reporting
  actions:
    - action: alert
      severity: warning
```

Things to know:

- **What a device declared is its last birth.** Each metric in `devices.last_birth_metrics` is
  watched, except one whose birth gave no value the historian keeps: a template, a data set, bytes or
  a null.
- **A `metric` a device named has not reported is a warning**, as for
  [`threshold`](#the-threshold-trigger): "Lathe 3 has not reported Spindle/LOAD." The automation is
  saved, and the device is not judged for the metric until its birth declares it.
- **A device's interval is learned, not set.** The platform keeps no reporting rate. Over the 24
  whole hours before a run, the read finds the hours in which each declared series of the device held
  one value through two readings or more, from the hourly rollups. The median number of readings in
  those hours is how often the series restates, and the slowest series sets the device's interval.
  The appliance restates every metric every 120 seconds, so its devices' interval is `2m`.
- **A device that sends only changes is not judged.** It has no such hour. Nor is a device before the
  rollups hold a whole hour of it.
- **A metric has stopped when its device has gone on reporting.** A metric was last sent at its newest
  reading, or at the birth that stated it if that is later. It has stopped when the device's newest
  reading of any metric is more than `intervals` of its intervals after that. Both times are the
  device's. A device that goes quiet as a whole, or a platform that cannot store readings, raises
  nothing here: the device's status says it is offline, and a gateway that stops reporting raises
  Gateway Stale.
- **A metric the historian no longer holds has stopped.** It sent nothing for longer than the
  historian keeps raw readings (14 days by default), so it has no latest value at all.
- **It is judged every five minutes**, at the runs on a whole five minutes. Between them it reads
  nothing and its states stay as they are. With the appliance's `2m` and the default of 3, a metric
  that stops is found 6 to 11 minutes after it last arrived.
- **There is no `for`.** The intervals are the hold: it fires at the first run that finds the metric
  stopped.
- **It resolves when the metric arrives again**, or when the device leaves what it watches: it goes
  offline, its schemas are detached, or its last birth stops declaring the metric.
- **One alert for each metric.** A device with three silent metrics has three alerts.
- **It does not see a sensor the appliance still restates.** The appliance republishes each metric at
  its last value, so a sensor that fails behind it keeps arriving, unchanged. A
  [`frozen_value`](#the-frozen_value-trigger) trigger finds a number that does.

The summary names the device, the metric and how long it has sent nothing:
`Lathe 3: Spindle/LOAD has sent nothing for 14m, more than 3 intervals of 2m`. The silence is
rounded down to its unit, so "more than" stays true. The alert's values are `silent_seconds`,
`every_seconds` and `intervals`.

It has no past read, so [Try Against History](#trying-a-draft-against-history) says it cannot be
tried.

### The `frozen_value` trigger

It fires when a number a device declared has read one value for a long while, and has read another
value before: a sensor stuck on its last good reading, which looks plausible and never crosses a
threshold. A number that has never varied, a setpoint or a serial number, does not fire. It watches
devices that are online and have a schema attached, as `stopped_reporting` does.

| Key | Required | What it is |
| :--- | :--- | :--- |
| `trigger` | Yes | The type: `frozen_value`. |
| `device` | No | One device id, or a list of 1 to 500, each judged only while it is online and has a schema attached. Left out, every such device, including those added later. |
| `metric` | No | One number's catalogue name. Left out, every number each device declared at its last birth. Not a derived metric, and not text or a boolean. |
| `intervals` | No | How many of the device's intervals a number may read one value for: a whole number from 5 to 1,000. `60` when left out. |

```yaml
- id: a-number-is-frozen
  alias: A number is frozen
  description: A number has read one value for 60 of its device's intervals. Check the sensor.
  triggers:
    - trigger: frozen_value
  actions:
    - action: alert
      severity: warning
```

Things to know:

- **It watches numbers.** Each metric in `devices.last_birth_metrics` whose birth gave a number is
  watched. A state, a text or a boolean holding one value is how most of them work.
- **A device's interval is learned as `stopped_reporting` learns it**, by
  `automation_device_intervals()`: the median count of readings in the hours a series restated one
  value, over the last day, the slowest series setting it. A device that sends only changes is not
  judged: a number that stops moving there stops arriving, which `stopped_reporting` finds.
- **A number is frozen when it has read one value for more than `intervals` of its device's
  intervals**, by the device's clock, from the first reading of that value to the newest, and it has
  read another value before. With the appliance's `2m` and the default of 60, that is two hours.
- **What it knows of each series is kept** in `frozen_value_series`: the value it holds and since
  when, its newest reading, and whether it has ever varied. A run reads only the readings since each
  series' newest, as a count, the least and greatest value and the first and last time, so it does not
  read the history again.
- **A series it sees first** is filled from its newest number. Whether it has varied comes from the
  hourly rollups of the 30 days before. Its hold starts at that reading, so a sensor already stuck when
  the automation is saved fires after its intervals have passed again.
- **A run that finds a second value ends the hold.** The next run that finds one value starts it again,
  at the newest reading it knew, so a hold may count from up to one run late, never early.
- **It is judged every five minutes**, at the runs on a whole five minutes, as `stopped_reporting` is.
- **There is no `for`.** The intervals are the hold.
- **It resolves when the number moves**, or when the device leaves what it watches: it goes offline,
  its schemas are detached, or its last birth stops declaring the number.
- **One alert for each number.**

The summary names the device, the number, the value it holds and for how long:
`Lathe 3: Spindle/LOAD has read 42.5 % for 2h, more than 60 intervals of 2m`. The hold is rounded
down to its unit, so "more than" stays true. The alert's values are `held_seconds`, `value`,
`every_seconds` and `intervals`.

It has no past read, so [Try Against History](#trying-a-draft-against-history) says it cannot be
tried.

### The `alert` action

It raises an alert on the Alerts page, in History and in the counter, for the device and metric
that breached. It resolves when the breach ends, or when the automation is turned off or deleted.

| Key | Required | What it is |
| :--- | :--- | :--- |
| `action` | Yes | The type. `alert` is the one this release has. |
| `severity` | Yes | `critical`, `warning` or `info`: the vocabulary an alert's severity holds. |

### Conditions

There are none yet. A condition is a check made when a trigger fires, as in Home Assistant, and the
first one arrives with a later release. `conditions` is accepted when it is left out or empty, so
the shape of a file does not change when it comes.

## How an automation is evaluated

The platform database evaluates every enabled automation once a minute. Nothing else has to run.
A run reads the historian, judges each device, and writes the alerts. It writes them as any other
alert is written, so acknowledging, suppressing and sending one work as they do for the rest.

The list is how a `threshold` trigger is judged. A `stopped_reporting` trigger and a `frozen_value`
trigger are judged at the runs on a whole five minutes, with no `for`, as
[`stopped_reporting`'s section](#the-stopped_reporting-trigger) and
[`frozen_value`'s](#the-frozen_value-trigger) say. The confirming, the state and the hold below are
every type's.

- **A run reads the latest value of each metric a `threshold` trigger watches.** It asks the
  historian once for each metric. A metric watched on 150 devices or more is read on every device
  that publishes it, and the run keeps the devices it watches. Naming that many devices would cost
  the historian more. A metric watched on fewer devices is read on those devices only. A derived
  metric's current value is [computed from the minutes](#a-threshold-on-a-derived-metric) instead.
- **The latest value is compared, whenever it arrived.** A device that sends a reading only when it
  changes is compared by its last reading. A value that is a flag, a text or not a number is no
  reading.
- **A breach fires when it has held for `for`.** The first run that finds the value breaching
  starts the clock. The first run at which `for` has passed, with the value still breaching, raises
  the alert.
- **A hold is judged at each run, so it rounds up to a run.** `for: 30s` fires at the second run,
  about a minute after the first. `for: 5m` fires at the sixth. A `for` of `0s` fires at the first
  run that finds the breach.
- **An alert resolves at the first run that finds the value back inside the threshold.** A breach
  that ends before `for` has passed raises nothing. The next breach starts the clock again.
- **A changed threshold starts the clock again for a breach that has not yet fired.** An alert that
  is already firing stays firing while the new threshold is breached, and resolves when it is not.
- **No reading is not a breach.** A device with no latest value is left as it was. It may never
  have published, or last have published longer ago than the historian keeps raw readings (14 days
  by default). A firing alert stays firing, and a breach that is waiting to fire neither starts nor
  clears. Silence that should raise an alert is [`stopped_reporting`](#the-stopped_reporting-trigger)'s.
- **Each run confirms the alerts it holds.** A reminder is sent only while the last run confirmed
  the alert, within the past five minutes.

The state of each device is in `automation_trigger_states`: when its breach began, when it began to
fire, its last value (a `stopped_reporting` trigger's is the seconds since the metric was last
sent, a `frozen_value` trigger's the seconds the number has held), when that value arrived, and the last run's verdict, `breached`, with what it judged against.
Every signed-in role may read it at `/rest/v1/automation_trigger_states`. Nobody writes it but the
evaluator.

The hold is one function, `automation_hold()`, which writes nothing. A run hands it each pair's state
and its verdict now, and writes what it says. [Trying a draft against
history](#trying-a-draft-against-history) hands it the verdicts of every minute of a window, so the two
judge a breach alike.

### When the historian cannot be read

A run that cannot read the historian changes nothing. It fires no alert and resolves none, and the
state is left as it was. It raises one platform alert instead, **Automations Not Evaluated**, with
the fingerprint `condition:not-evaluated`. The first run that reads the historian again resolves it.

Alerts that were firing stay firing meanwhile. No reminder is sent for them, because no run is
confirming them.

### What an alert holds

- **The name** is the automation's `alias`, and **the severity** is the `alert` action's.
- **The subject** is the device, so the alert opens on the Devices page and its history is the
  device's.
- **The summary** is the trigger type's. A `threshold` trigger's names the device, the metric, the
  value and the threshold:
  `Lathe 3: Spindle/BEARING_TEMPERATURE is 82.5 °C, above 80 °C for 5m`. A measured metric's value and
  threshold carry its unit, as the dashboard says it. A `%` or a `°` stands against the number
  (`42%`), and any other symbol follows a space. A unit with no symbol is printed as its code. A metric
  with no unit has none. For a derived metric the value is rounded to three decimals and followed by
  its window: `Press 1: Controller/PARTS_PER_HOUR is 4.167 over the last hour, below 5 for 10m`. A
  `stopped_reporting` trigger's [says how long the metric has sent nothing](#the-stopped_reporting-trigger),
  and a `frozen_value` trigger's [how long the number has held its value](#the-frozen_value-trigger).
- **The labels** are `severity`, `entity_type`, `metric`, `automation` (the automation's `id`) and
  `trigger_id`.
- **The values** are the trigger type's. A `threshold` trigger's are `value`, the reading that fired
  it, and `threshold`. `value` is not rounded, and neither carries a unit: the `metric` label names
  it, and a script reads the numbers here and not from the summary. A `stopped_reporting` trigger's
  are `silent_seconds`, `every_seconds` and `intervals`, and a `frozen_value` trigger's `held_seconds`,
  `value`, `every_seconds` and `intervals`.
- **It has no Grafana rule.** The alert counter and the device's drawer do not link to Grafana for it.

## Trying a draft against history

`backtest_automation(p_doc, p_from, p_to)` replays a file of one automation, saved or not, over a past
window, and says when it would have fired. It writes nothing, sends nothing, and is not an Audit Trail
event. **Try Against History**, beside **Save** in an automation's Edit YAML dialog, calls it.

- **It is checked as the save checks it**, once, by the work `apply_automations(p_doc, true)` does, and
  it tries what that check says the save would store. An Administrator or a Shopfloor Manager may call
  it, with the second factor where the switch asks for one. A draft the save refuses is refused with the
  same reasons, a device that is not there among them. A warning refuses nothing here either.
- **Each whole minute of the window is an instant**, up to now. At each one a trigger judges the last
  reading of the minute that ends there, as a run at that instant would have found it. A quiet minute
  keeps the value before it, as History carries it.
- **The window starts from the newest reading before it**, within the 14 days of raw readings the
  historian keeps by default: the one a run at its first minute would have read. The hourly rollup
  alone cannot say which that is, because a stop longer than its refresh reaches back leaves the last
  hours before the stop unrolled. So where a device's hours stop short, the past read takes its latest
  reading, or its newest minute since its newest hour if it has read since.
- **A derived metric's value at an instant is the one a run would have judged then**: a rate or a time
  in state over the hour before it, a sum at the minute before it, as
  [a threshold on a derived metric](#a-threshold-on-a-derived-metric) says. It is computed from the
  inputs' minutes, read once for the window and the hour before it, the first value carried in as
  History carries it. A derived metric has no near miss inside a minute: its value comes from whole
  minutes.
- **The hold is the evaluator's**, `automation_hold()`, so `for`, the firing and the end are judged as a
  run judges them, a minute apart.
- **The window reaches as far back as the one-minute rollups do**, 180 days by default.
- **It is bounded.** The devices and metrics it watches, each counted over the minutes of the window and
  120 more, may be at most 500,000 pair-minutes: a week on 49 devices, a day on 320, or 6 hours 20
  minutes on 1,000. The 120 are what a pair costs whatever the window, most of it in checking the draft
  as the save does, once. A derived metric counts each of its inputs twice, over the window and, for a
  rate or a time in state, the hour before it: an input's minute costs two to three times a measured one
  to read and compute, and gives a row only where the value changes. So a rate fits a week on 24 devices
  or an hour on 1,041, and a sum of two inputs a week on 12 or an hour on 694. On 1,000 devices a rate or
  a time in state fits 1 hour 10 minutes, and a sum of two inputs 5 minutes. Above it, the refusal says
  how many devices fit the window and how long a window fits the devices. The bound keeps a backtest of
  readings every minute within a few seconds, under the 8 s a signed-in call may take.

A refusal is `{status: "refused", reasons}`, each reason `{path, message}` as the save's are, and the
editor marks its lines. What only a backtest cannot try is `{status: "cannot_try", reasons}`, in the
same shape, and the editor marks nothing, because the save would take the draft: a file of more than
one automation, a condition (no condition type can check a past instant yet), a trigger type with no
past read, a trigger that fires from a queue, and more than the bound. A result is
`{status: "tried"}`:

| Key | What it is |
| :--- | :--- |
| `from`, `to`, `minutes` | The first and last instant judged, and how many, a minute apart (`every_seconds`). |
| `series`, `read` | The devices and metrics it watches, and how many had a reading in the window. |
| `count`, `seconds` | How many alerts it would have raised, and for how long in all. |
| `short` | How many stopped within two minutes (`short_seconds`): the sign of an alarm that fires and clears again. |
| `still_firing` | How many were still firing when the window ended. Their length runs to the window's end. |
| `occurrences` | Each one, `{device, device_name, metric, trigger, start, end, seconds, value}`, oldest first. `trigger` is its trigger's place in the list, and `value` the reading the breach began with, the value that crossed. |
| `near_misses` | Counted apart: `held_short`, a breach that stopped before its `for`, and `within_a_minute`, a minute whose maximum (for `above`) or minimum (for `below`) crossed while its last reading did not. No run once a minute sees the second. `listed` has each, as an occurrence, with its `kind`. |
| `devices` | Each device with an occurrence or a near miss, its counts and its time firing, the noisiest first. |

The two lists hold at most 500 each (`listed_at_most`). The counts cover them all.

What it cannot see is said on the result in the dialog: a reading is judged once a minute, so a crossing
inside one minute is a near miss and no occurrence, as no run would raise it. A device is judged by
the asset model of today.

## What the database does with a file

One function, `apply_automations(p_doc, p_dry_run)`, checks and applies a document. The page calls
it twice: once with `p_dry_run` true for the preview, once with it false when the person confirms.

- **It answers one result per automation:** its `key`, its `status` and, for a refusal, `reasons`.
  The status is `new`, `changed`, `unchanged` or `refused`. For a changed automation `changes`
  lists the keys that differ.
- **Each reason has a `path` and a `message`.** The path is a JSON path, such as
  `$[0].triggers[1].above`, which the editor maps back to a line.
- **`warnings`, in the same shape, are what is kept but may not do what it says**, such as a device
  that has not reported its trigger's metric. They refuse nothing: a file with warnings and no
  reasons is applied, and a preview carries the same warnings. The editor marks their lines as
  warnings. One from a blueprint is placed on the input it comes from, as a reason is.
- **Every field is checked, and every reason is reported,** so a file is fixed in one pass. A trigger
  whose type is missing or unknown is refused at its type alone, since its other keys are its type's. A
  file holds at most 500 automations and 10,000 devices across its triggers.
- **All or nothing.** With any refusal, nothing is written. A preview writes nothing either.
- **A file never deletes.** An automation the file leaves out is left alone. Deleting one is a
  separate act, its drawer's **Delete Automation**. Home Assistant's `automations.yaml` is the whole
  set; an Aber file is a batch of changes.
- **An automation is found by its `id`.** A changed one keeps the trigger rows of the same type that
  still name the same device and metric, or name none, so an alert already firing for them keeps its
  fingerprint.
- **An omitted key means its default.** A file without `enabled` turns a disabled automation back
  on. Render a file with `automations_document()` and edit that, rather than writing from memory.

`automations_document(p_keys)` renders the rows back to this shape, all of them or the keys asked
for, with each device's name and place for the comment beside its id.
`apply_automations(automations_document() -> 'automations', true)` reports every automation
unchanged.

## When a device goes

An automation is bound to the devices it names.

- **Archiving a device archives the triggers that name it.** They are kept, and nothing evaluates
  them. Restoring the device brings them back, and enables nothing.
- **Deleting a device removes them.**
- **An automation left with no live trigger is disabled,** and the Audit Trail records why.
- **Turning an automation off, deleting it, or archiving or deleting a trigger's device resolves
  its open alerts.** So does a file that removes a trigger or points it at another device or
  metric. A new threshold does not: the trigger keeps its identity and its alert.

An alert an automation raises has the fingerprint `condition:<trigger id>:<device id>:<metric>`,
composed by `automation_alert_fingerprint()` and nowhere else.

## Blueprints

A blueprint is one automation with named inputs where the machines differ. The same rule on twenty
lathes is one blueprint and twenty short automations, each giving it its lathes; a change to the rule
is one change. The shape is Home Assistant's blueprints'. A blueprint is a file of its own, uploaded
on the Automations page's **Blueprints** tab. None ship with Aber, as a fresh install is a blank slate:
the files below are examples to upload.

### A blueprint file

```yaml
blueprint:
  id: bearing-hot
  name: Bearing too hot
  description: A bearing above its limit for a while. Check the coolant feed first.
  input:
    machines:
      name: Machines
      selector:
        device:
          multiple: true
    temperature:
      name: Bearing temperature
      selector:
        metric:
          type: number
          unit: °C
    limit:
      name: Limit
      description: In the metric's unit.
      default: 80
      selector:
        number:
          min: 0
    hold:
      name: For
      default: 5m
      selector:
        duration: {}
triggers:
  - trigger: threshold
    device: !input machines
    metric: !input temperature
    above: !input limit
    for: !input hold
actions:
  - action: alert
    severity: warning
```

The file is a map of four keys: `blueprint`, the header, then `triggers`, `conditions` and
`actions`, written as an automation's are. The header holds these.

| Header key | Required | What it is |
| :--- | :--- | :--- |
| `id` | Yes | The blueprint's fixed name, as an automation's `id` is. A file with the same `id` changes that blueprint. |
| `name` | Yes | The name the list shows: 1 to 120 characters. |
| `description` | No | What it is for, up to 1,000 characters. |
| `input` | No | Each input under its own name: 1 to 64 lowercase letters, digits or underscores, starting with a letter. At most 50. |

An input is a set of these keys.

| Input key | Required | What it is |
| :--- | :--- | :--- |
| `selector` | Yes | What the input takes: one of the selectors below, with its options. |
| `name` | No | What a person calls it: 1 to 120 characters. |
| `description` | No | What it is for, up to 1,000 characters. |
| `default` | No | The value an automation that leaves the input out takes. A device input has none: a blueprint never names a device. |

- **`!input <name>` is where an input goes.** It fills one whole value, such as `above: !input limit`,
  never part of one and never a whole list. It is a substitution, not a template language: no
  expressions, no conditions. In JSON, which the browser sends and the API takes, it is
  `{"!input": "limit"}`, and the editor writes it back as `!input limit`.
- **The checks when it is saved:** every `!input` names a declared input, every declared input is
  used, each input's selector fits the field it is in, and the blueprint names no device. Then the
  rest of the file is checked as an automation's is, with each input taken out; what depends on an
  input's value is checked where the blueprint is used.

### Selectors

A selector says what an input takes. This release has five, and refuses any other.

| Selector | Options | Takes | Fits |
| :--- | :--- | :--- | :--- |
| `device` | `multiple`: true for a list of devices, false (the default) for one | A device id, or a list of them, as the Devices page shows them | `device` |
| `metric` | `type`: `number`, `boolean` or `text`; `unit`, as the metric catalogue writes it | A catalogue metric's name, of that type and unit | `metric` |
| `number` | `min` and `max` | A number | `above`, `below`, `intervals` |
| `duration` | None: `duration: {}` | A length of time, such as `30s`, `5m` or `1h` | `for` |
| `severity` | None: `severity: {}` | `critical`, `warning` or `info` | An alert's `severity` |

**A selector fits a field by the field's own definition** in the JSON Schema: a field marked
`"x-completes": "metric"`, or holding a metric's name, takes a `metric` selector; a number a
`number`; the `for` pattern a `duration`; the severities a `severity`. The database holds the same
in `automation_types.selectors`, which each type's migration describes
(`describe_automation_type_selectors()`) and mirror check 239 holds to the schema. Whether a device
reports the metric it is given is the field's type's to say, as it is for an automation written whole.

There is no `area`, `cell`, `role` or `person` selector yet. They come with the place condition and
the `notify` action of [#1170](https://github.com/Harri-Llewelyn/Aber/issues/1170).

### Using a blueprint

```yaml
- id: lathes-bearing-hot
  alias: Lathes bearing hot
  use_blueprint:
    blueprint: bearing-hot
    input:
      machines:
        - 3f1c9a6e-2b4d-4e8a-9c71-5d0e8f2a4b13
        - 8f1c9a6e-2b4d-4e8a-9c71-5d0e8f2a4b14
      temperature: Spindle/BEARING_TEMPERATURE
      limit: 85
```

`use_blueprint` names the blueprint by its `id` and gives each input's value under `input`. An input
left out takes its default, and one with no default is refused. **Use Blueprint**, in a blueprint's
drawer, opens the editor on a new automation made from it, with its inputs to fill in.

- **It is expanded in the database, before the parse.** `apply_automations()` asks
  `expand_automation_blueprints()` for the blueprint's triggers, conditions and actions with each input
  in its place, and checks and applies them as it does an automation written whole. Its rows are those,
  with the blueprint and the inputs kept beside them, so the evaluator knows nothing of blueprints.
- **A refusal is placed on the input it comes from.** A metric the catalogue does not have is
  reported at `temperature`; one in the blueprint's own text is reported at `use_blueprint.blueprint`,
  "In blueprint bearing-hot: ...".
- **Editing one is editing its inputs.** Its document, and Edit YAML, write its `use_blueprint`, and
  its rows only under `expanded` in `automations_document()`. A file that gives it rows of its own
  makes it one written whole.
- **Detach From Blueprint**, in its drawer, keeps its rows as they are and drops the link
  (`detach_automation_blueprint()`). Home Assistant calls this *Take control*. A change of the
  blueprint no longer reaches it.
- **Try Against History tries it as it expands**: the dialog asks `expand_automation_blueprints()` for
  the expanded automation and tries that, saved or not.

### Changing and deleting a blueprint

`apply_automation_blueprint(p_doc, p_dry_run)` checks a blueprint file and saves it, previewed first as
a file of automations is.

- **A change expands every automation made from it again, in one transaction**, under one causation
  id, so the Audit Trail reads the change and the automations it changed as one act. The preview says
  "This changes 20 automations" and lists them.
- **A change that would leave one of them refused is refused**, each reason naming the automation and
  placed on the line of the blueprint that causes it: an input it does not give and the blueprint now
  needs, a value the new selector refuses. Nothing is written.
- **A blueprint is deleted only when no automation is made from it**
  (`delete_automation_blueprint()`). Until then the refusal names them: detach them, or delete them,
  first.
- **Export**, in its drawer, downloads its file as `<id>.yaml`. A blueprint names no device, so a file
  from one site uploads on another.

Each act writes one Audit Trail row in the asset lane: `AUTOMATION_BLUEPRINT_CREATED`,
`AUTOMATION_BLUEPRINT_CHANGED` and `AUTOMATION_BLUEPRINT_DELETED`. The writers are an automation's.

### Another example: a machine that stops reporting

```yaml
blueprint:
  id: stopped-reporting
  name: Machine stopped reporting
  description: No reading for a while from a machine that should be sending one.
  input:
    machines:
      selector:
        device:
          multiple: true
    intervals:
      name: Intervals missed
      default: 3
      selector:
        number:
          min: 2
          max: 100
    severity:
      default: warning
      selector:
        severity: {}
triggers:
  - trigger: stopped_reporting
    device: !input machines
    intervals: !input intervals
actions:
  - action: alert
    severity: !input severity
```

## Who may write

An Administrator or a Shopfloor Manager applies, turns on and off, and deletes automations, and saves,
deletes and detaches from blueprints. Every signed-in role reads them. With the second-factor switch on, a writer needs a session that gave its
code. Each act writes one Audit Trail row per automation, in the asset lane, naming who did it:
`AUTOMATION_CREATED`, `AUTOMATION_CHANGED`, `AUTOMATION_ENABLED`, `AUTOMATION_DISABLED` and
`AUTOMATION_DELETED`.

The database design, and why it is shaped so, is in
[`supabase/README.md`](../supabase/README.md#automations-are-kept-as-rows-0255).

## Adding a trigger, condition or action type

A type is part of a release, not a setting. This section is for whoever adds one. A type attaches in
one place: a definition in the JSON Schema, its own functions, and a row that names them. The core
calls it by name, and nothing else is declared again (`0360`).

### 1. The definition

1. **Give the type a definition of its own** under `$defs` in
   [`automations.schema.json`](../frontend/public/json-schema/automations.schema.json), titled with its
   name, such as `stoppedReportingTrigger` titled `stopped_reporting`. Its type key (`trigger:`,
   `condition:` or `action:`) has a `const` of the name. Give every key a description: the editor shows
   it on hover. Close it with `"additionalProperties": false`.
2. **List it in its list's `oneOf`**, one `$ref` a line. The editor reads the `oneOf`: completion,
   hover and a new item's snippet come from the definition, with no code of their own. A list with no
   type yet, as `conditions` is, also needs its `items` and a `maxItems` the core allows.
3. **Keep a key's meaning.** `device`, `metric` and `for` mean the same in every type: one device id or
   a list, a catalogue metric, and how long a trigger's breach must hold. A setting of the type's own is
   a key of its own. Keep every value a literal. A type's name matches `^[a-z][a-z_]{0,31}$`.

### 2. The functions

A migration of the type's own declares them, each `SET search_path TO 'public'`, and revokes them from
`PUBLIC`, `anon`, `authenticated` and `service_role` by name: the core calls them as the owner, and the
table refuses a function an API role may execute. Name them for the definition, as
`threshold_trigger_parse()` is for `thresholdTrigger`.

| Function | For | Arguments | Answers |
| :--- | :--- | :--- | :--- |
| parse | every type | `(p_item jsonb, p_path text, p_context jsonb)` | `{reasons, rows}`, and `warnings` if it has any |
| read | a trigger judged at each run | `(p_triggers jsonb, p_at timestamptz)` | `TABLE (trigger_id uuid, entity_id uuid, metric_name text, value double precision, observed_at timestamptz, breached boolean, judged jsonb)` |
| past read | a trigger judged at each run that can be tried against history | `(p_triggers jsonb, p_from timestamptz, p_to timestamptz)` | `TABLE (trigger_id uuid, entity_id uuid, metric_name text, instant timestamptz, value double precision, breached boolean, judged jsonb, brushed double precision)` |
| words | a trigger | `(p_pairs jsonb)` | `TABLE (trigger_id uuid, entity_id uuid, metric_name text, words text, "values" jsonb)` |
| check | a condition | `(p_pairs jsonb, p_at timestamptz)` | `TABLE (condition_id uuid, trigger_id uuid, entity_id uuid, metric_name text)` |
| run | an action | `(p_fired jsonb, p_at timestamptz)` | `void` |

- **Parse** checks the type's own keys and references. The core has already checked the type, that
  every key is one the type takes, `for`, and each device in `device`. `p_context.devices` is the
  devices it kept, each `{id, path, position}`, or null when `device` is left out. Each reason is
  `{path, message}`, from `automation_reason()`, at the key's path. `warnings`, in the same shape, are
  what is kept but may not do what it says, such as a device that has not reported the metric; they
  refuse nothing, and a type that has none leaves the key out. With no reason, `rows` is what to
  store: a trigger's one per device, each `{device_position, entity_id, metric_name, settings}` (one with
  no `entity_id` watches every device the read reads); a condition's or an action's one
  `{settings}`. `settings` holds the type's own keys as the file writes them, and the renderer writes
  them back beside the type key, so a file re-applies unchanged.
- **Read** answers one row for each pair (a device and a metric) that has a reading, with its value,
  when it arrived, whether it breaches, and what it judged against. It reads only the triggers it is
  given: `p_triggers` is the live ones, each a trigger row as JSON (`id`, `automation_id`, `entity_id`,
  `metric_name`, `comparison`, `threshold`, `hold_seconds` and `settings`). A pair with no reading has
  no row, which is no breach. It reads at the instant `p_at`, the run's. It raises when the historian
  cannot be read, and the core says so.
- **Past read** judges the same rule at every whole minute from `p_from` to `p_to`, from the one-minute
  rollups, so a draft can be [tried against history](#trying-a-draft-against-history). It answers a row
  for each instant a pair's value is new, and one at `p_from` for the value carried into the window: the
  core carries each verdict to the next. The value an instant judges is the last of the minute that ends
  there. `brushed` is a value the minute held that met the rule when its last did not, for the near
  misses, or null. Read a metric once for its pairs, as a read does: one remote query a minute would cost
  the window's length. A trigger it cannot read is refused with `feature_not_supported`, the reason as the
  message and the trigger's id as the detail, then, after a space, the key the reason is about, if it
  names one (threshold's names `metric` for a derived metric of a kind it cannot replay). A type
  without one cannot be tried, with that reason.
- **Words** says each breaching pair for an alert, one row each, in one call for a run's pairs:
  `words` follows the device's name in the summary (`Lathe 3: Spindle/LOAD is 82.5 %, above 80 %`), and
  `values` are the numbers the alert keeps. A pair it leaves out is said by its metric's name.
- **Check** answers the pairs that pass, of those due to fire. A pair a condition stops waits, pending,
  and fires at the first run at which every condition passes.
- **Run** does the action for each pair that fired, once, when it fires. Actions run in the order of
  the automation's list. Each pair carries the summary, the alert's values, and the action's row.

### 3. The row

After its functions, the migration registers the type, as `0372` registers `stopped_reporting`:

```sql
SELECT public.register_automation_type('stopped_reporting', 'triggers',
  p_keys => ARRAY['trigger', 'device', 'metric', 'intervals'],
  p_parse => 'stopped_reporting_trigger_parse', p_read => 'stopped_reporting_trigger_read',
  p_words => 'stopped_reporting_trigger_words', p_fires_from => 'read');
```

A trigger with a past read names it next, as its own call, as `0364` names threshold's:
`register_automation_type()` keeps its first arguments, and a second form of it would make the first
migration's call ambiguous.

```sql
SELECT public.register_automation_past_read('threshold', 'threshold_trigger_past_read');
```

`p_keys` starts with the type key and is the definition's properties, which mirror check 71 holds.
Then say which selector each of its fields takes, so a blueprint can put an input there, as `0376`
describes threshold's:

```sql
SELECT public.describe_automation_type_selectors('threshold',
  '{"metric": "metric", "above": "number", "below": "number"}'::jsonb);
```

Each field and its selector follows from the field's definition (mirror check 239). A type that
describes none takes an input only at `device`, and at a trigger's `for`, which are the core's.
Write the name, the list, `p_keys` and `p_parse` first, in that order: the check reads them so.
`p_most` bounds how many one automation may hold. `p_writers` names the roles that alone may write an
automation that holds the type. A trigger that fires once for each event, from a queue, is
`p_fires_from => 'queue'`; no such type exists yet, and the first brings the queue. The call runs on
every boot and writes only a change.

### 4. The words for people, and the checks

- **This page:** a section for the type, titled `` ### The `<name>` trigger `` (or condition, or
  action), with a table of its keys and whether each is required. Drift check 290 finds the type in its
  list's `oneOf` and fails until the section is there.
- **The help page,** [`help/pages/automations.md`](../help/pages/automations.md), and the list's words:
  an entry in `TRIGGER_WORDS` in `frontend/src/utils/automations.js`. A type with none is shown by its
  name.
- **Fixtures** in [`supabase/automations-fixtures/`](../supabase/automations-fixtures/): a valid file
  that uses the type, and one for each refusal. `test_an_automation_type_attaches_in_one_place.py`
  fails for a registered type that no valid fixture uses or that the schema does not define.
- **A db suite** for the type's rules and its read. The core's own suite plants a type of its own, as
  this recipe does, and is the example to copy.
- **A past read joins the backtest's guard.** `test_a_draft_automation_is_tried_against_history.py` steps
  the evaluator minute by minute over one series and tries the same series, and fails when their
  occurrences differ. Add the type's case beside the planted one.

### What needs nothing

The parse of an automation and its lists, the re-upload, the renderer, the state, the hold, the
firing and the resolving, the backtest's checks, hold and result, the conditions and the actions' order, a device's lifecycle (`0257`),
`automations_for_entity()`, which already gives the reason `site-wide`, the alert's fingerprint,
resolving alerts (`0287`), the automation's drawer, History's alerts, i3X, the AAS export and the
backups need no change.
