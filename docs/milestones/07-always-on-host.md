# Milestone 7: Always-on host

## Goal

The user's tools keep working while their computer is off. One always-on machine that they control runs the host
process. Their servers and computers connect to it, and none of them holds a copy of the logins.

```text
Linux servers ----+
Windows computer -+-->  host process --> headless browser --> websites
Assistants -------+     (keeps logins and sessions)
                             |
                             +--> phone, when a person is needed
```

This is a large milestone. Tasks 1 to 5 (Linux) and 6 to 8 (access from servers) can become two milestones when it is
planned in detail.

## Decide first

**Decided:** the host unlocks its secrets with a passphrase that the user types after each restart. There is no TPM
support and no key file on the disk. This is built: see [vault](../state-and-integrations.md#vault).

One question is left, and only the user can answer it: **which machine is the host?** This design assumes Linux. It
should be used only by the user. A machine at home is better than one in a data center, whose address may cause more
challenges.

## Demo

1. Turn off the Windows computer.
2. On a Linux server, reached over SSH from a phone or another computer, run the sample text tool from this repository:

   ```text
   lempuyang-demo invoices
   ```

   Expected: the invoices are listed.
3. End the demo site's session and switch on phone approval. Run it again. Expected: the terminal prints "Approve this
   sign-in on your phone", and lists the invoices after approval.
4. Restart the host machine. Expected: the tool works again after the user unlocks the vault.
5. Remove that server's token on the host. Expected: the tool is refused.

The demo site runs on the host machine.

## Scope

- A Linux version of the lock. Secrets and the data folder are done
- Running as a service that starts at boot and restarts after a crash
- Unlocking the vault from another computer after a restart
- SSH connections from the host to the user's servers
- A separate token for each server, limited to chosen APIs
- Moving from the Windows host

## Out of scope

Access from the internet, use by other people, more than one host, macOS, and a general web API.

## Interfaces added

```text
lempuyang host token add <name> --api <api name> [--api <api name>]
lempuyang host token list
lempuyang host token remove <name>
```

```ts
defineHost({
  // As before, plus:
  tunnels: [{ server: "me@server.example", remotePort: 4718 }],
});
```

## Behavior

**Access from servers.** The host opens an SSH connection to each server and makes its MCP address available there:

```text
ssh -N -R 127.0.0.1:4718:127.0.0.1:4718 me@server.example
```

- The router at home needs no open ports, because the host makes the connection.
- The address is on localhost at both ends. Other users of that server can still reach it, so every request needs a
  token.
- Use an SSH key made only for this, limited on the server to opening that one port. It must not allow commands.
- Reconnect after a failure, waiting longer each time. Check the server's identity, and stop if it changes.

**Tokens.** The host stores only a hash of each token. `token add` shows it once. A server that is broken into can use
the allowed tools until its token is removed, but it can't get passwords, cookies or the browser.

**Text prompts.** A tool on a server gets a phone approval message as text. For a challenge, the phone gets the handover
link as before. Codes by SMS or email can be typed only into a program that talks to the host directly, never through an
assistant. Finding a safe way to do that from a server is part of this milestone. Until then, use the phone handover.

**Moving from Windows.** Enter the credentials again on the new host and sign in there. Don't copy sessions or keys.
Then remove them from the old host, so that both don't sign in to the same account.

## Tasks

1. Get the decision above, and update this file.
2. Check the risks below.
3. Build the Linux version of the lock.
4. Make sure that the unlocked key stays while nobody is logged in (lingering).
5. Build the service, with its own user account and no more rights than it needs.
6. Build tokens for each server.
7. Build SSH connections from the host.
8. Write the sample text tool, the moving guide, the demo and the README section.

## Acceptance tests

- All earlier tests pass on Windows and Linux.
- After a restart and an unlock, the credentials and sessions are still there.
- No key or password can be read from a copy of the disk.
- After the host process is killed, it starts again and causes no extra login or prompt.
- After an SSH connection is cut, it returns by itself. A changed server identity stops it.
- The SSH key can't run a command on the server.
- A token reaches only its own APIs. A removed token stops working at once.
- Nothing listens on an address other than localhost, on the host or on a server.

## Risks to check first

- **The vault.** Test it on the real machine, through a real restart.
- **Headless Chromium on the host.** Check its system libraries, its sandbox under a service account, its memory use,
  and the processor type if it is a small ARM computer.
- **How sites see the host.** Websites may treat a new machine as a new device. Expect a sign-in, and perhaps a
  challenge, for every account.
- **Tools on servers.** There is no Linux ARM version of `dc` v1.5.0, so building on an ARM server needs another way.
