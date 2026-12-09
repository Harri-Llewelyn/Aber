## What this page is for

This page is yours. It shows the account you are signed in with, how the dashboard looks to you, whether an alert raises a notification on your desktop, where you are signed in, your MFA and the apps you have allowed. What you choose here applies to you, on any browser you sign in on. It does not change anything for anyone else.

To open it, select your avatar at the foot of the sidebar, then select **Profile**.

To open one of its tabs, select the arrow beside your avatar. The tabs are listed above your avatar, as any page's tabs are listed under it, and the tab you are on is marked. The arrow shows while the sidebar shows the page names. **Collapse all tabs** closes the list.

The settings for the whole site are on the **Settings** page, not here.

## What the controls do

- **Account** shows your picture, your email address and your role. Your email address is how you sign in, and it cannot be changed here. Only an Administrator can change your email address or your role, on **Access Control › People**. That is true for an Administrator too: another Administrator changes yours.
- **Display name**, on the **Account** tab, is the name other people see you by. Type it, then select **Save**. To remove it, empty the box and select **Save**. **Your display name**, below, says where it shows.
- **Picture**, the first row of the **Account** tab, puts a picture beside your name, for everyone who signs in to Aber to see. It is also on your account control at the foot of the sidebar and in the account menu. Select **Choose Picture**, then pick a PNG, JPEG or WebP file of up to 10 MB. The row shows how it will look. Select **Save** to keep it, or **Discard** to drop it. **Remove** takes it off. **Your picture**, below, says who sees it.
- **Change Password**, on the **Password** row, opens a dialog. Give your current password, then the new one twice. The new one needs at least 12 characters. Your other sessions are signed out. The session you are using stays open.
- **Copy Token**, on the **Access token** row, copies your access token. The page never shows the token itself. The row shows the time it stops working. **Calling the API as yourself**, below, says where to paste it.
- **Copy Key**, on the **Publishable key** row, copies the site's publishable key. Some tools ask for it beside your token. It is public: every browser that opens the dashboard is given it.
- **Appearance** holds your **Theme** (dark or light), your **Sidebar layout** and your **Single-key shortcuts**. Choose a value, then select **Save** on its row. **Discard** puts back the value you had.
- **Sidebar layout** has three choices. **Expand on hover** shows the page names while the pointer is over the sidebar. **Expanded** always shows them, and the page makes room. **Collapsed** shows icons only.
- **Single-key shortcuts** are keys that act on one press. `?` opens the list of shortcuts. `/` goes to the page's search box. `[` and `]` move to the previous and next tab. They are on unless you turn them off. Turn them off if you use speech input, which can type them by mistake. Ctrl K and the arrow keys still work. The **Keyboard shortcuts** button in the top bar still opens the list.
- **The Theme and Sidebar layout switches in the account menu** change the same settings as this page. They apply at once, with nothing to save. Use whichever is nearest. In the account menu, select **Light** or **Dark** for the theme. For the sidebar, select **Hover** (Expand on hover), **Expanded** or **Collapsed**.
- **Desktop notifications**, on the **Notifications** tab, is off until you turn it on. Turn on the switch, then select **Save**. Your browser asks whether to allow notifications. **Desktop notifications**, below, says what you get, and what to do if it does not work.
- **Sessions** lists every place you are signed in: each browser, each program and each service. **Your sessions**, below, says what it shows.
- **End**, on a row of the **Sessions** tab, signs that session out. A dialog asks first. It names the session and says when it was last active. Select **End Session** to end it. The session you are using has no **End**: use **Sign Out** for it.
- **Sign Out of All Other Sessions**, on the **Sessions** tab, signs out every session but the one you are using. A dialog says what it ends before anything happens. Select **Sign Out of All Other Sessions** in the dialog to end them.
- **MFA** (multi-factor authentication) lists the authenticator apps you have added. **Add Authenticator** adds one, and **Remove** on a row removes it. **Your MFA**, below, says how, and what it changes when you sign in.
- **Allowed Apps** lists each app you let sign you in, such as Grafana. **Revoke** on a row takes that back. **Apps you have allowed**, below, says what it does.
- **Sign Out**, in the account menu, signs you out of the dashboard in this browser. Your other browsers stay signed in, and so do Grafana and Node-RED, which keep their own sign-in. It also signs you out of the forge in every browser, and of Studio where your site runs it. Where the dashboard is still signed in, they sign you in again by themselves. To sign out everywhere else, use **Sign Out of All Other Sessions** on the **Sessions** tab.
- **A browser you do not use for 7 days** asks you to sign in again. An open dashboard keeps itself signed in, so a wall display stays open. The site can set another time, or none.

## Calling the API as yourself

Your access token lets another tool act as you. Use it to try the API in Swagger UI, to browse in i3X Explorer, or in one curl request. You do not type your password into any of them.

1. On the **Account** tab, select **Copy Token** on the **Access token** row.
2. Paste the token into the tool:
   - **Swagger UI** (`https://docs.<domain>`): select **Authorize**. Paste the token under **bearerAuth**, without the word "Bearer". Then come back to this page and select **Copy Key**. Paste the key under **apiKeyAuth**.
   - **i3X Explorer**: set **Authentication** to **Bearer Token**, and paste the token.
3. When the token stops working, select **Copy Token** again. You get the current one.

What the token can do:

- It acts as you, with your role. Anyone who holds it can do what you can, so keep it to yourself.
- On a standard install it lasts at most an hour from when it was issued. The row shows the exact time.
- Signing out of this browser ends it.
- The dashboard renews its own token before it runs out. It does not renew the copy you made.

A tool that needs a token that lasts longer, such as a script or a service, should not use yours. It uses a machine identity's token instead. A machine identity is an account for software, not a person. Its token works on the API, the i3X server, the AAS API and the Factory+ Directory. An Administrator issues its token on the **Access Control** page.

## Where your choices are kept

Your choices are saved with your account, so they follow you to another PC. On a shared PC, the next person to sign in gets their own choices, not yours.

This browser also keeps a copy. The page uses it to show your theme straight away, before your account answers. The sign-in page uses it too, so it shows the theme last used on this PC.

The first time you sign in after this page was added, your account takes the choices this browser already had.

## If your choices cannot be saved

Sometimes your account cannot be reached, for example while the network is down. Then Appearance shows a warning. The page uses this browser's choices instead.

A change you make then applies in this browser only. The next time you sign in, your account's choices come back.

## Your display name

Your display name is shown first wherever you appear. Your email address stays the way you sign in.

- **On the Audit Trail, Approvals and People, your email address is always shown beside the name.** Two people can have the same name, and anyone can type any name. The email address tells them apart.
- **In the account menu and on the Entities page's Retired tab, the email address is shown when you point at the name.**
- **Without a display name,** you are shown by your email address alone.
- **It can be up to 80 characters.** Spaces at either end are removed. A line break, a tab or another control character is refused.
- **An Administrator can also set it,** with **Change Name** on the **People** tab of **Access Control**.
- **Each change is recorded in the Audit Trail,** with the old name, the new name and who changed it.

**A new name shows everywhere at once.** Pages read the name when they open. So a person who changes their name is shown under the new one, even beside things they did before.

**The email address beside it is the one the account has now, unless the page says it is the one they had at the time.** Approvals and Entities say so. They keep the address the person had when they proposed, decided or deleted something. A decision made before Aber 1.8.0 kept no address. Approvals shows an Administrator the address the decider has now instead.

## Your picture

Your picture shows at a glance whose session is open. That helps on a shared PC, even with the sidebar collapsed. Beside your name, it shows at a glance who did what.

- **Everyone who signs in to Aber sees it.** It shows beside your name on **Access Control › People**, on **Approvals** beside a change you proposed or decided, and in the **Audit Trail** beside a change you made. It is also on your account control at the foot of the sidebar, in the account menu, and on this page. Choose one you are happy for everyone to see.
- **It never takes the place of your name.** Your name and email address always show beside it.
- **Without a picture,** your initials show instead, from your display name. Without a display name, the person icon shows.
- **It is shrunk before it is uploaded.** The page keeps the middle square of the picture and makes it 256 by 256 pixels. A phone photo of several megabytes uploads as a few tens of kilobytes.
- **Only the picture is uploaded.** A camera or phone stores other details in a photo, such as where it was taken. Those are left behind.
- **Nothing outside the site is asked for a picture.** Aber does not use Gravatar or any similar service.
- **Older backups keep a picture you replaced or removed** until they are deleted in turn. The site's backups copy every stored file.
- **An Administrator can remove it** with **Remove Picture**, on **Access Control › People**. The Audit Trail records who removed it. You can upload another.
- **If an Administrator removes your access,** your picture is deleted. If your access is restored, you come back with no picture.

## Desktop notifications

When an alert starts firing, your browser can show a notification on your desktop. You see it from another window, with the dashboard behind it. It is off until you turn it on. The choice is yours alone.

To turn it on:

1. On the **Notifications** tab, turn on **Desktop notifications**.
2. Select **Save**. Your browser asks whether to allow notifications from this site.
3. Choose **Allow** in the browser's prompt.

What you get:

- **One notification when an alert starts firing.** It names the alert and its severity. It names the device or gateway the alert is about, and where it is. It shows no readings: the alert counter has those.
- **It needs a dashboard tab open somewhere.** With none open, nothing arrives. The **Notifications** tab of the **Settings** page sets up other ways to tell people.
- **It is not repeated.** An alert that is still firing does not raise another notification each time it repeats.
- **It closes by itself** when the alert resolves, or when someone acknowledges it.
- **An acknowledged alert raises nothing.** Nor does an alert in a suppression window. When the window ends and the alert is still firing, you get the notification then.
- **Select it** to open the dashboard where the alert counter opens the alert: an automation's alert on its automation, a device's or a gateway's on its drawer, and any other on a page you can open.

If it does not work:

- **The switch is off and says the address is not secure.** A browser allows notifications only on an HTTPS address, or on localhost. Ask your Administrator for the site's HTTPS address.
- **The tab says the browser has blocked notifications.** Open the site's settings in your browser, usually from the icon at the left of the address bar. Set **Notifications** to **Allow**, then reload the page.
- **The tab says the browser has not been asked yet.** Select **Allow Notifications**. Signing in on a new PC with the switch on asks too, at your first click or key press.
- **The switch is off and says the browser does not support them.** Use another browser.

Your choice follows you to any PC you sign in on. Each browser asks for its own permission. A site cannot turn notifications on for you. A site that does not want them blocks them in its browsers' policy.

## Your sessions

A session is one sign-in. Each browser you sign in on has its own. So do Grafana, Node-RED and the forge, Studio where your site runs it, and any program that signs in as you.

The **Sessions** tab lists your sessions and nobody else's. The one you are using comes first, marked **This browser**. The rest follow, the most recently used first.

- **Where** names the browser and the system, such as "Chrome on Windows". A script or other program shows as "A program". Point at the name to see what the browser reported in full.
- **A service's session** shows the service, such as "Grafana", marked **Service**. Studio and the forge are listed the same way. The service signed you in from its own server, so the list cannot say which device you used.
- **No address is recorded** for any session.
- **Started** is when you signed in. **Last active** is when the session last renewed its access. An open dashboard renews about once an hour.

What ending a session does:

- **The API refuses it at once.** A dashboard open with that session asks for a sign-in on its next request.
- **Studio and the forge** refuse it on their next request.
- **Node-RED's editor** signs you out within a minute.
- **Grafana** signs you out when its access runs out: within an hour on a standard install.
- **The Audit Trail records it**, in your lane, with you as the person who did it. Administrators and Auditors can read it. **End** records the session it ended, named as this list names it. **Sign Out of All Other Sessions** records how many sessions it ended. **Sign Out** records nothing.

**A session nobody uses for 7 days ends by itself.** It can stay listed for about a day after that. The site can set another time, or none.

## Your MFA

MFA (multi-factor authentication) asks for a code from an authenticator app on your phone. With an authenticator added, signing in asks for the code after your password. Someone who learns your password then cannot sign in without your phone. Any app that shows 6-digit codes works.

Every role can set up MFA. An Administrator can make it required on the **Settings** page, under **Security**.

While it is required, Administrators and Shopfloor Managers need it to change the platform. That covers saving a change, deciding an approval, issuing a credential and every change on People. It covers signing in to Node-RED, Studio and the forge too. Without an authenticator you can still read everything, and Grafana still signs you in. A change you try is refused, with a link to this tab. Add an authenticator, and try again.

Operators and Auditors are never asked for it.

To add one:

1. On the **MFA** tab, select **Add Authenticator**.
2. Give it a name, such as "Work phone". Select **Continue**.
3. Scan the QR code with your authenticator app. If the app cannot scan, type in the key shown under the code. If the app asks, choose a time-based key.
4. Enter the 6-digit code the app shows. Select **Add Authenticator**.

Adding one signs you out of your other browsers and services, such as Grafana and Node-RED. This browser stays signed in.

To remove one, select **Remove** on its row. A dialog asks first. Select **Remove Authenticator** to remove it. With none left, your password alone signs you in. If the dialog asks for a code, enter one from that app first.

What happens when you sign in:

- **After your password, the sign-in page asks for your code.** Open your app and enter the 6 digits it shows for this site. They change every 30 seconds.
- **With two apps added**, choose which one the code is from.
- **Sign Out** is on the same page, if you want to stop there.
- **Grafana, Node-RED, Studio and the forge** sign you in through the dashboard. If this browser has not given a code yet, they ask for it there.
- **Each time you enter a code, your sessions that have not given one end.** That includes Grafana, Node-RED, Studio and the forge, in every browser. Each signs you in again through the dashboard when you next open it.
- **A password reset link** asks for your code before you choose the new password.
- **If you remove the app you signed in with** and have another, the dashboard asks for a code from the other one.

**If you lose your phone**, ask an Administrator to select **Reset MFA** in your drawer on **Access Control › People**. Your password alone then signs you in, and you can add a new authenticator here. While MFA is required, add one before you change anything.

## Apps you have allowed

Some apps sign you in with your Aber account: Grafana, Node-RED and the forge, and Studio where your site runs it. The first time one does, it asks you to allow it. You answer once, and it remembers.

The **Allowed Apps** tab lists the apps you have allowed, and nobody else's. The newest comes first.

- **App** names the app, such as "Grafana". Aber's own apps are marked **Aber**.
- **Allowed** is when you allowed it. Point at it for the date and time.
- **Can read** is what the app may read about you. `openid` is who you are, `email` is your email address and `profile` is your name and picture.

To take an approval back:

1. Select **Revoke** on the app's row. A dialog says what happens.
2. Select **Revoke Approval**.

What revoking does:

- **The app's sessions for you end at once.** It cannot renew its access, and the API refuses it.
- **The app notices on its own schedule.** Studio and the forge refuse your next request. Node-RED signs you out within a minute, and Grafana within an hour on a standard install.
- **The app asks you again** the next time it signs you in. Allow it again, and it works as before.
- **Your role does not change,** and your other sessions stay signed in.
- **The Audit Trail records it**, in your lane, with you as the person who did it. Allowing an app is recorded too.

An Administrator can also revoke your approval, on **Access Control › Apps**.

## What is not here

Your notification history is not kept here. It belongs to the browser tab, and it is cleared when you sign out.
