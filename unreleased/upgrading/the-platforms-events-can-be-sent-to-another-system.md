### From 1.12.0, the platform's events can be sent to another system

Aber can now post its events to another system, such as an ERP or a maintenance system: a device or
a gateway added, archived, restored or deleted, a device held in Quarantine or approved, a gateway's
credential issued and a schema added. An Administrator adds a subscription for each system on
Settings › Notifications. Until then nothing is sent, and the upgrade changes nothing a site must act
on.

- **Each event is signed with the webhook's signing key**, so nothing is sent until one is issued,
  and the system's host must be on the webhook's **Allowed Hosts**. The subscription's dialog offers
  to add it.
- **The functions pod opens the connection.** A site with `networkPolicy.enabled` lets it reach each
  subscription's host, as it lets it reach the webhook's: add the host to the rule
  [the webhook's note](../../help/site/upgrading.md#from-180-alerts-can-be-sent-to-a-webhook) puts in
  `networkPolicy.extraEgress`. Without it every event fails, and the delivery log says the receiver
  could not be reached.
- **The delivery log lists each event's delivery** beside the alerts', with the subscription as its
  channel. An Operator does not see them, as an Operator does not read the Audit Trail.
