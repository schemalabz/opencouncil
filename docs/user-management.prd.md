# User Management

Read `docs/auth.prd.md` first. It describes the accounts, the roles and the
scopes. This document describes the users page of a superadmin, `/admin/users`.
Its code is in `src/app/[locale]/(admin)/admin/users`,
`src/components/admin/users` and `src/app/api/admin/users`.

## Create a user

A superadmin creates a user with an email address, an optional name, and any
number of roles. The app sends an invite email at once. The email greets the
person by name, or by the email address when there is no name. Its link opens the
sign-in page with the address filled in. The template is
`src/lib/email/templates/user-invite.tsx`.

The app keeps the user when the email cannot be sent, and tells the superadmin.

## Resend an invite

A superadmin can send the invite email of a user again. The resend also renews
the pending roles of that user.

## Change the roles of a user

A superadmin adds and removes roles in the dialog of the user. Each role is a
row of `Administers` in `prisma/schema.prisma`. A removal does not delete the
row. It sets `revokedAt`, so the history of the role stays.

A role that a superadmin adds for an account that never signed in is an invite.
It becomes a right at the first sign-in, and it expires after 14 days. The app
sends an invite email for it, on the domain of the new role. When the email
cannot be sent, the role stays and the superadmin sees a warning. An account that
signed in before holds the role at once, and the app sends no email. The section
"The lifecycle of an invite" of `docs/auth.prd.md` gives the full rules.

A superadmin is not the only person who invites. An `admin` of a city or of a
body invites on the Team tab of the city. An `admin` of a realm invites on
`/admin/team`. The section "Who grants" of `docs/auth.prd.md` says who can give
each role.

## Delete a user

A superadmin deletes a user on the same page. The section "What a deletion
leaves" of `docs/auth.prd.md` says what stays.
