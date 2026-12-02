### From 1.12.0, a gateway keeps the site's Sparkplug group

Read this if a gateway on your site was moved to another Sparkplug group in Edit Details. Most sites
need do nothing.

From 1.12.0, a gateway keeps the site's group, the one set at install as `ingestion.sparkplugGroup`
([#1229](https://github.com/Harri-Llewelyn/Aber/issues/1229)). Edit Details on the Gateways page has no
**Sparkplug Group** field. The database refuses a gateway created under any other group, and a change to
one, through the API too. A change back to the site's group is still accepted.

#### What a gateway under another group does

A gateway that was moved before 1.12.0 keeps its group, and goes on working. It cannot be moved to a
third group. To find one, run this on the platform database. No rows means every gateway is under the
site's group:

```bash
kubectl -n aber exec -i statefulset/supabase-db -c supabase-db -- psql -U supabase_admin -d postgres -c \
  "SELECT id, name, sparkplug_group, observed_sparkplug_group FROM gateways WHERE sparkplug_group <> public.sparkplug_group_default();"
```

`observed_sparkplug_group` is the group its edge node last published under.

#### Bringing one back

1. Set its group back to the site's, in the same way:
   `UPDATE gateways SET sparkplug_group = public.sparkplug_group_default() WHERE id = '<id>';`
   Its Factory+ Directory address moves at once.
2. Make its edge node publish under the site's group too, if it does not already. An enrolled Remote
   gateway keeps the group written into its flow until it is set up again or its flow is changed. Any
   other gateway is changed on the edge node itself.

Until the two agree, the Gateways page shows **Publishes under group X; registered under Y** on its
row and in its drawer, and the drawer offers one fix: set the edge node to publish under Y. When X is
the site's group, the edge node already publishes under it. Step 1 alone then clears the warning, with
the gateway's next message.
