-- 0031_seed_ticket_templates.sql — standard IT ticket templates (#46 follow-up).
-- Idempotent: prod already created these via the API, matched by UNIQUE(name).
-- created_by stays NULL for system-seeded templates.
INSERT INTO ticket_templates (name, ticket_type, priority, description) VALUES
('New hire setup', 'SERVICE_REQUEST', 'MEDIUM', $tpl$Set up a new joiner.

• Employee name:
• Department / team:
• Start date:
• Reporting manager:
• Equipment needed (laptop / monitor / headset / phone):
• Software and systems access needed:
• Desk / floor location:$tpl$),
('Laptop issue (not working / slow)', 'INCIDENT', 'MEDIUM', $tpl$Something is wrong with a laptop.

• Asset tag / device name:
• What is happening (won't boot, slow, crash, error):
• Since when:
• Exact error message (paste it or attach a screenshot):
• What you already tried (restart, charger, etc.):$tpl$),
('Printer or scanner issue', 'INCIDENT', 'LOW', $tpl$Printer / scanner is not working.

• Printer location (floor / area) and asset tag:
• What you were doing (print, scan, copy):
• Error shown on printer or computer:
• Is it affecting everyone or only you?
• Paper size / colour / duplex needed:$tpl$),
('Access request', 'SERVICE_REQUEST', 'MEDIUM', $tpl$Request access to a system or application.

• System / application:
• User who needs access:
• Access level needed (read / edit / admin):
• Business justification:
• Approver (manager name):
• Needed until (temporary access — date):$tpl$),
('Password reset or account locked', 'INCIDENT', 'HIGH', $tpl$Cannot sign in — password reset or locked account.

• Username / email address:
• System (Windows, email, ERP, VPN, other):
• Locked out or forgot password?
• Any error message:
• Best phone number to reach you:$tpl$),
('Email / Outlook problem', 'INCIDENT', 'MEDIUM', $tpl$Email is not working correctly.

• Mailbox / email address:
• What is wrong (can't send, can't receive, sync, calendar, crashed):
• Since when:
• Error message (attach a screenshot if possible):
• Other email clients affected (phone, webmail)?:$tpl$),
('Software installation request', 'SERVICE_REQUEST', 'LOW', $tpl$Request software to be installed.

• Software name and version:
• License key or approval reference (if any):
• Business need:
• Device asset tag / user:
• Installation needed by (date):$tpl$),
('Network or Wi-Fi down', 'INCIDENT', 'HIGH', $tpl$Network / Wi-Fi connectivity problem.

• Location (floor / room / desk):
• Scope: only me / team / whole floor / whole building:
• Wired, Wi-Fi or both:
• Error message or status shown:
• Since when (date and time):$tpl$),
('Asset return / offboarding', 'SERVICE_REQUEST', 'MEDIUM', $tpl$Return equipment for an employee leaving or changing role.

• Employee name:
• Last working day:
• Devices to return (asset tags: laptop, monitor, phone, accessories):
• Systems access to revoke:
• Handover / new owner (if any):$tpl$),
('Monitor or docking station not detected', 'INCIDENT', 'LOW', $tpl$Monitor / docking station is not connecting.

• Asset tag of monitor and dock:
• Laptop model:
• Cables used (HDMI, DisplayPort, USB-C):
• What happens (no signal, flickers, USB devices not working):
• Works with another laptop / port?:$tpl$)
ON CONFLICT (name) DO NOTHING;
