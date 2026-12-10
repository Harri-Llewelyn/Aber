## What this page is for

An automation watches a reading and raises an alert. For example: when the spindle bearing temperature on Lathe 3 stays above 80 for five minutes, raise a warning.

You write each automation as YAML, a plain-text format for lists and settings. There is no form. Write one in the page's editor, or upload a file that holds many.

Everyone who can sign in can read this page. An Administrator or a Shopfloor Manager writes automations and blueprints. For anyone else, each button that would change something is greyed, and its tooltip says who may use it.

## The list

Open **Automations** in the sidebar. It has a group of its own, under **Vocabulary**. Each row is one automation:

- **Automation** is its name, with its id under it. Select a row to open the automation beside the list.
- **Watches** says in words what its triggers watch, such as **Spindle/BEARING_TEMPERATURE above 80 for 5 min on Lathe 3**. Two or more devices are counted, as **on 2 devices**. After two triggers it says how many more there are.
- **Enabled** is a switch, with **On** or **Off** beside it. Turning one off resolves the alerts it raised. The change is recorded in the Audit Trail, and a toast links to the automation.
- **Firing now** says how many alerts it is raising. There is one for each device that is past its limit.
- **Last fired** says when it last raised an alert. **Never** means it has not.

**Search** comes first in the toolbar. It matches a name, an id, a description, a metric and a device's name. A heading sorts the table, and the address keeps the order.

The table fits the window. With less room, it hides **Last fired** first, then **Watches**. A list of one entity's automations hides **Applies because** before either. Open the automation to read what it watches and when it last fired. Every row is the same height: a long name or text is cut, and slides to show the rest when you point at the row or move to it.

Tick the box at the start of a row to pick it for **Export**.

## The Blueprints tab

A blueprint is one rule with blanks, called inputs, where the machines differ. Write the rule once, then make an automation from it for each group of machines, filling in the inputs. When the rule changes, every automation made from it changes with it. Blueprints work as Home Assistant's do.

The second tab, **Blueprints**, lists them. Each row shows the blueprint's name and id, its description, its inputs, and the automations made from it. Select an automation's name to open it. When there are more than the row can show, **and 3 more** opens the Automations tab on all of them.

Aber has no blueprints until you add one. **Upload** takes a blueprint file. [The format's reference](../../docs/automations.md#blueprints) has example files to start from. Before anything changes, the page shows what the file would do. A file with the id of a blueprint you already have changes it. The page then says how many automations the change would change, for example **This changes 20 automations**, and lists them. If the change would leave one of them without a value it needs, nothing is saved, and the reason names the automation.

Select a row to open the blueprint beside the list. The panel shows its id and description, what each input takes, the automations made from it, and its file. Its actions:

- **Use Blueprint** opens the editor on a new automation made from it. Fill in each input under `input:`. An input shown as a comment takes its default until you give it a value.
- **View in Automations** opens the Automations tab on the automations made from it, with a chip naming the blueprint.
- **Export** downloads the blueprint's file. A blueprint names no device, so the file works on another site too.
- **View in Audit Trail** shows who created, changed or deleted it, for anyone who may open the Audit Trail.
- **Delete Blueprint** asks you to type its name. It is greyed while any automation is made from it: detach those automations, or delete them, first.

An input fits one kind of value: one device or several, a metric, a number, a length of time or a severity. There is no area, cell, role or person input yet.

## The Built-in tab

The page has a third tab, **Built-in**. It lists the alerts Aber raises about itself, such as a gateway that has gone quiet or a backup that is overdue. They are not automations. You cannot change them here.

Select a row to read its rule and the alerts it is firing now, as an automation shows its own. Each alert firing now has **Acknowledge**, so an alert about no one device or gateway is acknowledged here. An alert from a rule your site wrote for itself opens a notice here instead, with that rule's alerts firing now. **Recent Firings** lists the alerts it raised before. [Built-in alerts](built-in-alerts.md) says what each one means and what to check first.

## Writing an automation

1. Select **New Automation**. The editor opens on an example, in a dialog over the list.
2. Replace the example's device. Type a device's name on the `device:` line and choose it from the list. The editor writes its id, because device names are not unique.
3. Name a metric. Type on the `metric:` line and choose from the list. Only metrics that hold numbers are offered.
4. Set `above:` or `below:` to a number, with no unit. The number is in the metric's own unit.
5. Select **Save**. A dialog checks the text and lists what saving would do, before anything changes. Select **Save 1 Automation** to apply it. The automation then opens beside the list.

The editor helps as you type:

- **Completion** offers keys, types, severities, devices and metrics. Press **Ctrl Space** to ask for it.
- **Point at a key, a device id or a metric** to read what it is. A metric shows its unit and the valid range its device's schema allows.
- **A wavy line** marks a problem. A threshold outside a metric's valid range is a warning: it can never fire, or it is always past its limit, but it is allowed. So is a derived metric that none of the device's schemas names, on an automation you saved before. A new trigger on one is refused. A device that has not reported the trigger's metric is a warning too, such as **Lathe 3 has not reported Coolant/Temp.** The automation is saved, and watches the metric from its first reading. A syntax error, or a reason the database refuses the file, is an error.
- **The page keeps no comments.** Put your words in `description:`. The name beside each device id is written again every time the automation opens.

Saving under a new `id:` makes a new automation. The old one stays as it was.

If the dialog lists a refusal, nothing is saved. Each reason names its line. Close the dialog, fix those lines, and save again. The editor marks the same lines. A warning, listed under its automation with its line, does not stop the save.

## Try it against history

Before you save, see how often an automation would have fired.

1. Open the automation and select **Edit YAML**, or write a new one. What the editor holds is tried, saved or not.
2. Select **Try Against History**, beside **Save**. A dialog judges the automation against past readings. It starts with the last 7 days.
3. To look further back, select **Last 30 days**. **Last 24 hours** looks at one day.

Nothing is saved or sent, and the Audit Trail records nothing. An Administrator or a Shopfloor Manager can use it, as they can save.

The dialog says:

- **How often it would have fired**, on how many devices, and for how long in all.
- **Short occurrences**: an alert that would have ended within 2 minutes. Many of them mean the limit sits too close to the usual reading. The alert would fire and clear again and again.
- **Near misses**, counted apart. A breach that ended before its `for` was up is one. So is a reading that crossed the limit and came back inside one minute.
- **Each device**, the noisiest first, when the automation watches more than one.
- **Each occurrence and each near miss**: the device, the metric, how long it lasted and the value it crossed with.

Things to know:

- **It judges each minute, as Aber does.** It reads each minute's last reading. A crossing inside one minute is only a near miss, because no alert would see it.
- **A derived metric is judged by its own rule.** A rate or a time in state is judged over the hour before each minute. A sum is judged at the minute before. Aber computes each value from the readings of its inputs, as an alert would.
- **Each device starts from its last reading before the window**, up to 14 days back, as Aber would have read it then. A device that was quiet keeps that reading until it reports again.
- **It reads the minutes the historian keeps**, 180 days by default.
- **A big automation over a long window cannot be tried.** The reason says how many devices, or how long a window, would fit. Try fewer devices or a shorter window. Each device counts 2 hours on top of the window. A derived metric counts each of its inputs twice, and a rate or a time in state the hour before the window too.
- **Some automations cannot be tried yet**: one with conditions, a `stopped_reporting` trigger and a `frozen_value` trigger. The dialog says which line. Nothing is wrong with the automation, so the editor marks nothing, and **Save** is not affected.
- **What Save would refuse is refused here too.** The dialog names its line, and the editor marks it, as for **Save**. Nothing was tried.

## The file

An automation file is a list. This one has one automation:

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

- **`id`** is the automation's fixed name. A file with the same `id` updates that automation.
- **`alias`** is the name the list shows.
- **`triggers`** says what starts it. A `threshold` trigger fires while a device's metric is `above` or `below` a number, for as long as `for` says. `device` takes one id, or a list of ids. Each device in a list fires on its own.
- **`for`** is a whole number and `s`, `m` or `h`, such as `30s`, `5m` or `1h`.
- **`actions`** says what it does. This release has one action, `alert`, with a `severity` of `critical`, `warning` or `info`.

Every key and every value is listed in [the format's reference](../../docs/automations.md). Anything not listed there is refused, never ignored.

## When a metric stops reporting

A sensor can fail while its machine keeps working. The device stays online, and only that reading goes quiet. A `stopped_reporting` trigger raises an alert when that happens. Nothing watches for it until you save an automation with one.

To watch every device, save this automation:

```yaml
- id: a-metric-has-stopped
  alias: A metric has stopped
  description: A metric a device declared has sent nothing for three of its intervals. Check the sensor and its wiring.
  triggers:
    - trigger: stopped_reporting
  actions:
    - action: alert
      severity: warning
```

- **It watches every modelled device**: one that is online and has a schema attached. A device with no schema is never judged. To watch only some devices, add `device:` with their ids.
- **It watches every metric the device declared** in its last birth certificate. To watch one, add `metric:`. A derived metric is refused, because Aber computes it and no device sends it. A device you name that has not reported the metric is a warning, and the automation is saved.
- **Each device sets its own pace.** Aber learns, from the last day, how often each device repeats a reading that has not changed. A metric has stopped when it has sent nothing for three of those intervals while the device went on sending others. Set `intervals:` to a whole number from 2 to 100 to wait for more or fewer.
- **A device that sends only changes is not judged**, because it has no pace to learn.
- **A device that goes quiet as a whole raises nothing here.** Its status on **Devices** says it is offline, and a gateway that stops reporting raises [Gateway Stale](built-in-alerts.md#gateway-stale).
- **It is checked every five minutes.** A Remote gateway repeats each reading every two minutes, so a metric that stops is found 6 to 11 minutes after its last reading.
- **The alert names the metric and how long it has been quiet**, such as **Lathe 3: Spindle/LOAD has sent nothing for 14m, more than 3 intervals of 2m**. There is one alert for each quiet metric. It resolves when the metric reports again, or when the device goes offline or loses its schemas.
- **A failed sensor behind a Remote gateway may not show.** The gateway repeats each metric at its last value, so its readings keep arriving. [A `frozen_value` trigger](#when-a-number-stops-moving) finds a number that does.
- **It cannot be tried against history.** **Try Against History** says so.

## When a number stops moving

A stuck sensor can keep sending its last good reading. The value looks fine and crosses no threshold. A `frozen_value` trigger raises an alert when a number stops moving. Nothing watches for it until you save an automation with one.

To watch every device, save this automation:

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

- **It watches every modelled device**: one that is online and has a schema attached. To watch only some devices, add `device:` with their ids.
- **It watches every number the device declared** in its last birth certificate. To watch one, add `metric:`. Text, a boolean and a derived metric are refused.
- **A number that has never moved does not fire.** A setpoint or a serial number is meant to hold one value.
- **Each device sets its own pace**, learned as for a metric that stops reporting. A number is frozen when it has read one value for 60 of those intervals. Set `intervals:` to a whole number from 5 to 1,000.
- **A device that sends only changes is not judged.** A number that stops moving there stops arriving, and a `stopped_reporting` trigger finds that.
- **It starts counting when you save it.** A sensor that is already stuck fires once its intervals have passed again.
- **It is checked every five minutes.** A Remote gateway repeats each reading every two minutes, so with 60 intervals a number frozen for two hours raises an alert.
- **The alert names the number, its value and how long it has held**, such as **Lathe 3: Spindle/LOAD has read 42.5 % for 2h, more than 60 intervals of 2m**. It resolves when the number moves, or when the device goes offline or loses its schemas.
- **It cannot be tried against history.** **Try Against History** says so.

## Upload and Export

**Upload** takes an `automations.yaml` file. Drop the file on the zone, or click the zone to choose it. **Choose Another** takes a different file. The page reads the file in your browser, then shows what applying it would do before it does anything:

- **New**, **Changed** and **Unchanged** automations, and **Refused** ones with each reason and the line it is on. Refusals are listed first. A warning is listed under its automation, which is still applied.
- **Apply 3 Automations**, the button, says how many it will write. It is greyed while anything is refused.
- **All or nothing.** If anything is refused, nothing is applied.
- **An upload never deletes.** An automation the file leaves out stays as it is. To remove one, open it and select **Delete Automation**.

**Export** downloads `automations.yaml`. With no row ticked it holds every automation. Tick some rows, and **Export** holds only those and counts them, for example **Export (2)**. An open automation's **Export** holds that one.

A file from another site needs its device ids changed first. Each site's devices have ids of their own.

## One automation

Select a row in the list. The automation opens beside the list, and the list keeps its search. Select the row again, or the panel's **×**, to close it. The panel shows:

- **A warning at the top** for a device it names that has never sent the metric it watches, such as **Lathe 3 has not reported Coolant/Temp.** Each device is a link to it on the **Devices** page. Past six, the rest are counted.
- **Its id and description**, the blueprint it is **Made From**, if it is made from one, what it **Watches**, whether it is **Enabled**, the devices it **Applies To** (**Site-wide** when a trigger names none), and when it **Last Fired**. A device marked **not reporting it** has never sent the metric the automation watches it for.
- **Firing now**: each alert it is raising, with its severity, its device and metric, and when it started. Each has **Acknowledge**, or **Withdraw** once acknowledged, with who acknowledged it and why. See [The alert counter](site-map.md#the-alert-counter).

Its actions:

- **Edit YAML** opens the automation as YAML, in a dialog. An automation made from a blueprint shows its `use_blueprint:`, so you change its inputs; its triggers and actions are the blueprint's. A comment beside each device id names the device and where it is. **Try Against History** and **Save** are beside **Cancel** at the foot. If you close the dialog with changes you have not saved, it asks first. **Discard Changes** throws them away, and **Cancel** goes back to them. Reloading the page asks too.
- **Recent Firings** lists the latest times it raised an alert, newest first, in a dialog. Each row shows the device, the metric and the severity. It says whether the alert is still firing, how long it fired, and the labels and values it carried. A heading sorts the rows.
- **Disable** or **Enable** turns it off or on at once.
- **Export** downloads this automation alone.
- **Detach From Blueprint**, for an automation made from a blueprint, keeps its triggers and actions as they are and drops the link. After that, **Edit YAML** shows them in full, and a change of the blueprint no longer reaches it.
- **View in Audit Trail** is there for anyone who may open the Audit Trail. It shows who created, changed, enabled, disabled or deleted this automation, and when.
- **Delete Automation** asks you to type the automation's name. Deleting an automation resolves the alerts it raised.

For an Operator or an Auditor, **Edit YAML** is read-only. You can read and copy the text. **Disable**, **Delete Automation**, **Save** and **Try Against History** are greyed, and say who may use them.

## From a device, and from an alert

- **On the Devices page**, open a device and select **View in Automations**. The number beside it is how many automations apply. The list opens on those, with a chip naming the device. Select the chip's **×** to see every automation again.
- **Applies because** says why each one applies. **Named** means one of its triggers names the device. **Site-wide** means it applies to every modelled device.
- **An alert an automation raised** opens that automation beside the list, from the alert counter or from its toast. The search holds its name, so the list shows it alone. Select **Clear filters** to see every automation again.

## In VS Code

To get the same completion and hover in VS Code, install its YAML extension. Start your file with the line the page shows under the editor. It looks like this, with your own address:

```yaml
# yaml-language-server: $schema=https://aber.example.com/json-schema/automations.schema.json
```

## What the states mean

- **Enabled** and **Disabled**: whether Aber evaluates it. A disabled automation raises nothing, and its open alerts are resolved.
- **Firing now**: it is raising at least one alert. The alert is in the alert counter and on History's Alerts tab.
- **An automation that has lost its triggers is turned off.** This happens when every device it named is archived or deleted. The Audit Trail says why. Restoring a device brings its triggers back, and leaves the automation off for you to turn on.
- **New, Changed, Unchanged, Refused**: what a file or a save would do to each automation.
