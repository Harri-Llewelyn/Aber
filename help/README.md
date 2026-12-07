# Help

These pages are for the people who install Aber and use it. Start with the install guide. Then
build your first machine with the tutorial. In the dashboard, the **?** button in the top bar opens
the help for the page you are on. **Pop out help**, the window beside the help panel's close
button, opens help in a window of its own. It stays in view while you work in other pages and tabs.

Everything here is written for someone new to Aber. Pages for people who change Aber's code are in
[`docs/`](../docs/README.md), and beside the code they describe.

## Site

- [Installing Aber](site/install.md): put the server on a Linux machine, sign in, and add your
  first gateway.
- [Remote gateways](site/remote-gateways.md): set up a gateway on its own hardware, keep it
  running, and fix it when something goes wrong.
- [Upgrading Aber](site/upgrading.md): move to a new release with one command, and what needs your
  attention when you do.
- [Running the server](site/running-the-server.md): install the server by hand, check it, reach it,
  upgrade or remove it, and the traps to know about.
- [Keeping Aber secure](site/security.md): who and what may reach Aber, and what an administrator
  does to keep it that way.
- [Bringing your own edge node](site/bring-your-own-edge-node.md): what an edge node you chose must do to send data to Aber.

## Guides

- [Build your first machine](guides/tutorial.md): connect one machine to Aber and watch its
  readings arrive.
- [Glossary](guides/glossary.md): the words Aber uses, in plain terms.

## Pages

The help for each page of the dashboard, in the order the sidebar lists them.

- [Site Map](pages/site-map.md): the front page, with each area drawn as its plan.
- [History](pages/history.md): a device's readings over a period you choose, charted.
- [Approvals](pages/approvals.md): changes that wait for someone to approve them.
- [Areas](pages/areas.md): the parts of your site, such as a hall or a yard.
- [Cells](pages/cells.md): the lines and bays where gateways and devices are put.
- [Gateways](pages/gateways.md): the computers that send your machines' data to Aber.
- [Devices](pages/devices.md): the machines, or parts of machines, that gateways send data for.
- [Schemas](pages/schemas.md): what a kind of device is expected to send.
- [Metrics](pages/metrics.md): the catalog of values that schemas are built from.
- [Vocabulary](pages/vocabulary.md): the terms that industrial standards define.
- [Automations](pages/automations.md): rules that watch a device's readings and raise an alert, written as YAML.
- [Built-in alerts](pages/built-in-alerts.md): the alerts Aber raises about itself, what each means, and what to check first.
- [Audit Trail](pages/audit-trail.md): what changed, who changed it, and when.
- [Capture](pages/capture.md): record what the broker carried, and play it back.
- [Cold Storage](pages/cold-storage.md): old readings, moved out of the live database.
- [Backups](pages/backups.md): take a backup, and see every backup run.
- [Entities](pages/archives.md): what is in service, what any ID names, and bringing back or deleting what was taken out of service.
- [System](pages/system.md): every service Aber runs, whether it is up, and how to reach it.
- [Access Control](pages/access-control.md): who and what may reach Aber.
- [Settings](pages/settings.md): the settings for the whole site.
- [Profile](pages/profile.md): your account, how the dashboard looks to you, and where you are signed in.

## Writing a page

Everything in this folder is for newcomers, so it follows the rules in
[Writing documentation](../CONTRIBUTING.md#writing-documentation). A page for a dashboard page goes
in `pages/`, named by the page's id. The Entities page is the one exception: its file is `archives.md`,
from before the page was renamed, because code and other pages cite that path.
