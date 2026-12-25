# Setting up sign-in

Rebox works without any of this: the setup link makes you the owner, and invite links let others in by name. A provider lets people come back on their own and lets you admit a whole work domain.

On a server made with `./rebox`, the address is already set, and `./rebox set GOOGLE_CLIENT_ID=... GOOGLE_CLIENT_SECRET=...` changes settings and restarts. Elsewhere, set `REBOX_ORIGINS` to the address people use, for example `https://graph.example.org`, and restart the API after a change. The first address in the list is the one invite links use.

Every provider sends people back to one place, which you register exactly as written:

```
https://graph.example.org/auth/callback
```

A provider appears on the sign-in page once its settings are present.

## Google

1. In the Google Cloud console, open **APIs & Services → Credentials** and create an **OAuth client ID** of type *Web application*.
2. Add the address above under **Authorised redirect URIs**.
3. On the consent screen, choose *Internal* if only your Workspace should sign in, or *External* for anyone. The scopes are `openid`, `email` and `profile`, which need no review by Google.
4. Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`.

A domain rule such as `example.com` admits Google Workspace accounts of that domain. Someone with a personal Google account on a work address needs an invite.

## X

1. In the X developer portal, open your app's **User authentication settings** and turn on OAuth 2.0 as a *Web App* (a confidential client).
2. Add the address above as the callback URL.
3. Set `X_CLIENT_ID` and `X_CLIENT_SECRET` to the OAuth 2.0 client id and secret, not the API key.

Rebox reads the handle, name and picture, and asks for `users.read` and `tweet.read`, the least X allows for that. X sign-in carries no email address, so domain rules and invites for one address do not apply to it.

## Cosign

Ask a Cosign admin to register an app client with the address above and the scopes `openid profile`. Set `COSIGN_CLIENT_ID`. There is no secret.

## Your own provider (Okta, Microsoft Entra, Auth0, Keycloak and others)

Register a web application with the address above, then set:

| Variable | Value |
| --- | --- |
| `OIDC_ISSUER` | the issuer, for example `https://example.okta.com` or `https://login.microsoftonline.com/<tenant id>/v2.0` |
| `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | from the registration (leave the secret empty for a public client) |
| `OIDC_NAME` | what the button says after "Continue with", for example `Okta` |
| `OIDC_TRUST_EMAIL` | `true` for Microsoft Entra, which does not say whether an address is verified. Only with an issuer for your one organisation, never a shared one |

## Trying it on one machine

```
pnpm --filter @rebox/api provider
OIDC_ISSUER=http://localhost:4400 OIDC_CLIENT_ID=rebox OIDC_CLIENT_SECRET=secret OIDC_NAME="Local sign-in" pnpm --filter @rebox/api dev
```

The first command starts a stand-in provider that lets you sign in as any of three made-up people. Never use it on a real server.

## If you are locked out

Run `./rebox sign-in-link <your id>` on the server. Elsewhere, make a one-time link into your account with the admin token:

```
curl -X POST -H "Authorization: Bearer $ADMIN_TOKEN" https://graph.example.org/v0/admin/users/<your id>/sign-in-link
```
