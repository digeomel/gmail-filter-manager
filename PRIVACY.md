# Privacy Policy — Gmail Filter Manager

_Effective date: 21 December 2026_

Gmail Filter Manager is an open-source Thunderbird add-on that lets you view and change the
filters of your own Gmail account(s). It has no server, no analytics and no advertising.

## What the add-on accesses

With your permission, granted on Google's consent screen:

- **Gmail filters and settings** (`gmail.settings.basic`): to list, create and delete your filters.
- **Gmail labels** (`gmail.labels`): to show label names and create labels used by filters.
- **Your Google account email address** (`openid`, `email`): to tell your connected accounts apart.
- **Modify messages** (`gmail.modify`), _optional_: requested only the first time you choose
  "Also apply to matching messages" for a filter, and used only then. The add-on asks Gmail for
  the IDs of the messages matching that filter in the places you selected, shows you how many there
  are, and after you confirm changes their labels as the filter would (for example archive, mark
  as read, apply a label, or move to Trash if the filter deletes).

The add-on does **not** read, download or send your email messages, and it changes messages only
when you apply a filter to existing messages as described above.

Inside Thunderbird it also reads:

- the sender and `List-Id` header of a message, only when you choose
  "Create Gmail filter from message…" on it, to pre-fill the filter;
- the email addresses of your Thunderbird accounts, to offer them for sign-in and to know which
  account a message belongs to.

## Where your data goes

Data flows only between Thunderbird on your computer and Google's own services
(`accounts.google.com`, `oauth2.googleapis.com`, `gmail.googleapis.com`). The developer receives
no data at all, and nothing is shared with or sold to anyone.

## What is stored, and where

- The Google OAuth client ID and secret that you enter, and the access/refresh tokens for each
  account you connect, are stored in Thunderbird's local extension storage on your computer.
- Filters and labels are loaded from Google when you use the add-on; they are not kept.
- Exports (`mailFilters.xml`) are saved only where you choose.

Signing out of an account revokes its token at Google and deletes it locally. Removing the add-on
deletes all of its stored data. You can also revoke access at any time at
<https://myaccount.google.com/permissions>.

## Google API Services User Data Policy

The add-on's use and transfer of information received from Google APIs adheres to the
[Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy),
including the Limited Use requirements.

## Changes and contact

Changes to this policy are published in this repository, with their history in git.
Questions: open an issue at <https://github.com/digeomel/gmail-filter-manager/issues>.
