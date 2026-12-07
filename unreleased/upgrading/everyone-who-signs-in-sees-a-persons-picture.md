### From 1.12.0, everyone who signs in sees a person's picture

Read this if anyone on your site has put a picture on their account. Nothing needs doing.

Before 1.12.0, a person's picture showed only to them, on their account control and their Profile
page. From 1.12.0, everyone who signs in to Aber with a role sees it beside the person's name on
People, Approvals and the Audit Trail ([#1239](https://github.com/Harri-Llewelyn/Aber/issues/1239)).
A picture already uploaded is shown too, with no new upload. Tell people before you upgrade, so
anyone who would rather not share theirs can remove it on their **Profile** page's **Account** tab.

An Administrator can now remove someone else's picture, with **Remove Picture** in their drawer on
**Access Control › People**. The Audit Trail records it.

#### The size limit

The `avatars` bucket now takes up to 128 KiB a picture, down from 512 KiB. The dashboard shrinks every
picture to a few tens of kilobytes before it uploads, so nobody who uploads from the dashboard sees a
change. A picture already stored stays as it is: the limit is checked only when a picture is uploaded.
The upgrade sets the new limit and the new read rule itself, when the chart's storage jobs run.
