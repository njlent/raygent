# Raygent Production and Store Release Checklist

Use this checklist before the first Raycast Store submission and for every later update.

## Current Readiness

### Blockers

- [ ] Fix the failing Windows npm shim resolution test in `tests/opencode.test.ts`.
- [ ] Create or sign in to a Raycast developer account.
- [ ] Replace `author: "njlent"` with the exact Raycast Store username. The current value returns 404 during Store validation.
- [ ] Change visible `raygent` titles to `Raygent`. Keep the machine-readable extension name as `raygent`.
- [ ] Fix `Raygent Diagnostics` title casing in the manifest and UI.
- [ ] Add the Store publishing script to `package.json`:

  ```json
  "publish": "npx @raycast/api@latest publish"
  ```

- [ ] Make `npx ray lint` pass without errors or warnings.
- [ ] Convert `CHANGELOG.md` to Raycast Store format:

  ```md
  # Raygent Changelog

  ## [Initial Release] - {PR_MERGE_DATE}

  - Initial release with Codex, Claude Code, and OpenCode support.
  ```

- [ ] Remove the README development/unstable warning only after readiness work is complete.
- [ ] Add Store screenshots. Raycast recommends at least three and permits at most six.
- [ ] Remove unused runtime assets. Put README media in top-level `media/`.
- [ ] Keep design sources such as `assets/icon-concepts/` outside the submitted extension.
- [ ] Triage the current low-severity transitive `esbuild` advisory.

### Already Passing

- [x] `npm run build`
- [x] `npm run lint`
- [x] 512 x 512 PNG Store icon
- [x] Apache 2.0 license
- [x] Valid Store categories
- [x] Committed `package-lock.json`
- [x] Current Raycast API dependency

## Production Readiness

### Functionality

- [ ] Test every command on current macOS.
- [ ] Test every supported command on current Windows.
- [ ] Test Codex App, Codex CLI, Claude Code, OpenCode App, and OpenCode CLI separately.
- [ ] Test list, search, details, replies, steering, stopping, approvals, questions, exports, handoffs, new tasks, diagnostics, and terminal resume.
- [ ] Test with no supported agent installed. Show useful empty and error states.
- [ ] Test with only one supported agent installed.
- [ ] Test corrupt, missing, and very large history files.
- [ ] Test paths containing spaces, apostrophes, Unicode, and Windows drive letters.
- [ ] Test against current versions of every supported agent.
- [ ] Confirm experimental Codex protocol failures degrade cleanly.
- [ ] Confirm Attention Center works on macOS and degrades correctly on Windows.

### Safety and Privacy

- [ ] Confirm approval actions never silently broaden permissions.
- [ ] Show command, working directory, reason, and permission scope before approval.
- [ ] Review every shell and PowerShell invocation for argument injection.
- [ ] Redact sensitive values from diagnostics, errors, exports, and copied reports.
- [ ] Document which local files and history locations Raygent reads.
- [ ] State that Raygent contains no external analytics.
- [ ] State whether data can leave the machine through installed agent tools.
- [ ] Verify third-party terms and trademark/logo usage for Codex, Claude, and OpenCode.
- [ ] Use fabricated, non-sensitive content in Store screenshots.

### Reliability and Maintenance

- [ ] Add GitHub CI for macOS and Windows using Node 22.
- [ ] Run `npm ci`, tests, lint, Raycast lint, and build in CI.
- [ ] Make all tests deterministic and platform-independent.
- [ ] Add regression tests for protocol and path bugs.
- [ ] Verify bounded memory with large histories and long-running refreshes.
- [ ] Define supported minimum versions for Raycast and each agent.
- [ ] Establish an issue-reporting and compatibility-response process.
- [ ] Keep a known-good commit for emergency fixes.

### Documentation and Store Presentation

- [ ] Explain prerequisites and setup for each agent.
- [ ] Add a first-run guide.
- [ ] Add a compatibility matrix.
- [ ] Add a privacy and data-handling section.
- [ ] Add troubleshooting and diagnostics instructions.
- [ ] Document known limitations.
- [ ] Add the GitHub issue/support link.
- [ ] Update manifest descriptions. The unified command currently omits OpenCode.
- [ ] Review every command and action title against Raycast Title Case guidelines.
- [ ] Capture three to six consistent 2000 x 1250 PNG screenshots with Raycast Window Capture and **Save to Metadata** enabled.
- [ ] Verify the icon in light and dark Raycast themes.

## First Store Submission

1. Create or sign in to a Raycast account. Record the exact Store username.

2. Update `package.json`:

   - Set `author` to the exact Store username.
   - Set the visible extension title to `Raygent`.
   - Correct visible command title casing.
   - Add the `publish` script.
   - Do not add a `version` property.

3. Finish the README, changelog, metadata, screenshots, and asset cleanup.

4. Run the complete automated gate:

   ```bash
   npm ci
   npm test
   npm run lint
   npx ray lint
   npm run build
   ```

   Every command must pass.

5. Run the extension locally:

   ```bash
   npm run dev
   ```

6. Complete the macOS and Windows manual QA checklist.

7. Commit the final source and verify a clean worktree.

8. Log the CLI in to Raycast:

   ```bash
   npx ray login
   npx ray profile
   ```

9. Submit the extension:

   ```bash
   npm run publish
   ```

   This authenticates GitHub and opens a pull request against `raycast/extensions`. It does not immediately publish the extension.

10. Inspect the generated pull request. Confirm that it contains only intended source, assets, metadata, README, changelog, and screenshots.

11. Address reviewer comments. While the submission pull request remains open, update it by running:

    ```bash
    npm run publish
    ```

12. After Raycast merges the pull request, the extension is published automatically.

13. Install the Store build on clean macOS and Windows environments and run final smoke tests.

## Publishing Updates

1. Pull the current project source.

2. If Store contributors or direct Store-repository edits exist, pull them into the source repository first:

   ```bash
   npx @raycast/api@latest pull-contributions
   ```

3. Implement the update.

4. Add a new entry at the top of `CHANGELOG.md`:

   ```md
   ## [Improved Agent Compatibility] - {PR_MERGE_DATE}

   - Describe the user-visible change.
   ```

5. Run the complete automated and manual QA gates.

6. Commit and push the project repository.

7. Submit the update:

   ```bash
   npm run publish
   ```

8. Address Store review comments. Rerun `npm run publish` to refresh an open update pull request.

9. After merge, Raycast automatically publishes the new Store build and updates users.

Raycast uses one implicit latest extension version. Do not add or bump a semantic version in the manifest.

## Official References

- [Prepare an Extension for Store](https://developers.raycast.com/basics/prepare-an-extension-for-store)
- [Publish an Extension](https://developers.raycast.com/basics/publish-an-extension)
- [Raycast Extension Versioning](https://developers.raycast.com/information/versioning)
- [Raycast Extension Best Practices](https://developers.raycast.com/information/best-practices)
