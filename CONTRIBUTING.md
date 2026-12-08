# Contributing

- [Communication](#communication)
- [Setting up a Development Environment](#setting-up-your-development-environment)
- [GitHub workflow](#github-workflow)
- [Open a Pull Request](#opening-a-pull-request)
- [Code Review](#code-review)
- [Best Practices](#best-practices)
- [Testing](#testing)
- [Security](#security)

HAX is open source, but many of the people working on it do so as their day job.
In order to avoid forcing people to be "at work" effectively 24/7, we want to establish some semi-formal protocols around development.
Hopefully, these rules make things go more smoothly.

As a potential contributor, your changes and ideas are welcome at any hour of the day or night, weekdays, weekends, and holidays.
Please do not ever hesitate to ask a question or send a pull request.

Beginner focused information can be found below in [Open a Pull Request](#opening-a-pull-request) and [Code Review](#code-review).

## Communication

Reporting issues? Our unified issue queue is a good place for this: https://github.com/haxtheweb/issues/issues
Need to discuss something via chat? Our [Discord can be joined here](https://discord.gg/aCGxmRHEJP).

## Setting up a Development Environment

HAX provides several options to make onboarding accessible for new contributors.

1. Use our [Dev Container](https://containers.dev/) for a ready-made environment powered by Docker
2. Use the built-in `hax party` module to develop from your local device, leveraging your existing `haxtheweb/create` install

Either way, we'll get you up and running with tooling, repositories, and the community.

### Dev Container

- Install Docker (or another container runtime)
  - [Windows](https://docs.docker.com/desktop/setup/install/windows-install/)
    - Ensure that you select the **WSL 2 Backend** option
    - Restart after install
    - Certain Windows editions are bundled with an old WSL 2 version. If Docker Desktop warns that WSL 2 is outdated, please update through the [Windows Store](https://aka.ms/wslstorepage) or run `wsl --update` in **PowerShell**.
  - [macOS](https://docs.docker.com/desktop/setup/install/mac-install/)
  - [Linux](https://docs.docker.com/desktop/setup/install/linux/)
  - [Dev Containers](https://containers.dev/) are broadly supported across OCI-compliant runtimes like Docker, Podman, and OrbStack.

After this step you're ready to go!

1. Clone the project with [Git](https://git-scm.com/install/) or [GitHub Desktop](https://desktop.github.com/download/)
2. Select **Open in VS Code**
3. Select **Install Recommended Extensions**
4. Select **Reopen in Container**!

### Local

#### System dependencies

- [git](https://git-scm.com/)
- [gh](https://cli.github.com/) (optional)
- [yarn](https://yarnpkg.com/)

`hax party` works great with just `git`, but contributors can get some extra convenience with GitHub's own `gh` utility. (You can fork repos directly from the CLI, rather than visiting the browser every time!)

#### Node.js configuration

For a local development environment, the official release of HAX may already be installed through `npm install -g @haxtheweb/create`. You'll need to give this project precedence over the global Node.js install.

- Run `npm link` in the root of the repository

This overrides the global install, so that every `hax` command references your changes to the project. The typical workflow includes two terminal windows:

1. Run `npm run dev` in the first terminal to watch for changes, then rebuild
2. Use the second terminal interactively with `hax`, inspecting and testing your work

#### Working on haxcms-nodejs too

`hax start`, `hax serve` and launching a new site run the haxcms-nodejs bundled with the CLI, which is the last published release, not main. When you are changing the backend, run your checkout instead (build it first, since the CLI runs its `dist/`):

```bash
cd haxcms-nodejs && npm run build
hax backend set ../haxcms-nodejs   # every launch, until `hax backend clear`
# or for one run: hax serve --backend ../haxcms-nodejs
# or for one shell: export HAXCMS_NODEJS_PATH=~/haxtheweb/haxcms-nodejs
```

Every launch prints which haxcms-nodejs it runs and where it came from, and warns when the checkout's `dist/` is older than its `src/`. `hax backend` shows the current choice. This replaces `npm link ../haxcms-nodejs` in create, which `npm install` undoes.

## GitHub workflow

We work primarily using pull requests and forks. In order to work most effectively, we ask that you FORK any project you are wanting to contribute to in our ecosystem. After taking a fork, submit a pull request while pointing to the associated issue tied to this pull request.

## Opening a Pull Request

Pull requests are often called a "PR".
HAX generally follows the standard [github pull request](https://help.github.com/articles/about-pull-requests/) process.

Common new contributor PR issues are:

- Not referencing the issue that the PR resolves
- Not describing the scope of the solution effectively
- Include mentions (like @person) and [keywords](https://help.github.com/en/articles/closing-issues-using-keywords) which could close the issue (like fixes #xxxx) in commit messages.

## Code Review

To make it easier for your PR to receive reviews, consider the reviewers will need you to:

- Write [good commit messages](https://chris.beams.io/posts/git-commit/)
- Break large changes into a logical series of smaller patches which individually make easily understandable changes, and in aggregate solve a broader issue

When reviewing PRs from others [The Gentle Art of Patch Review](http://sage.thesharps.us/2014/09/01/the-gentle-art-of-patch-review/) suggests an iterative series of focuses which is designed to lead new contributors to positive collaboration without inundating them initially with nuances:

- Is the idea behind the contribution sound?
- Is the contribution architected correctly?
- Is the contribution polished?

Note: if your pull request isn't getting enough attention, you can use our [Discord channel](https://discord.gg/aCGxmRHEJP) to get help finding reviewers.

## Best practices

- Write clear and meaningful git commit messages.
- If the PR will _completely_ fix a specific issue, include `fixes #123` in the PR body (where 123 is the specific issue number the PR will fix. This will automatically close the issue when the PR is merged.
- Make sure you don't include `@mentions` or `fixes` keywords in your git commit messages. These should be included in the PR body instead.
- When you make a PR for small change (such as fixing a typo, style change, or grammar fix), please squash your commits so that we can maintain a cleaner git history.
- Make sure you include a clear and detailed PR description explaining the reasons for the changes, and ensuring there is sufficient information for the reviewer to understand your PR.
- Additional Readings:
  - [chris.beams.io/posts/git-commit/](https://chris.beams.io/posts/git-commit/)
  - [github.com/blog/1506-closing-issues-via-pull-requests ](https://github.com/blog/1506-closing-issues-via-pull-requests)
  - [davidwalsh.name/squash-commits-git ](https://davidwalsh.name/squash-commits-git)
  - [https://mtlynch.io/code-review-love/](https://mtlynch.io/code-review-love/)

## Release notes

Releases are cut and published to npm by a maintainer (`npm run release`); nothing in CI publishes. The `CHANGELOG.md` entries are generated by `commit-and-tag-version` from conventional commit messages (`feat:`, `fix:`, ...), so a release whose commits are not conventional gets an empty entry there. To populate the notes for a release, after the tag is pushed, a maintainer can create a GitHub release for that tag and use "Generate release notes" (or `gh release create <tag> --generate-notes`). The grouping is configured in [`.github/release.yml`](.github/release.yml) and is driven by PR labels; label a PR `skip changelog` to leave it out.

## Testing

Unit tests are ideal but not required to be written for proposed changes and enhancements.

## Security

Please don't report security vulnerabilities in public issues. Follow [SECURITY.md](SECURITY.md) and submit a private advisory at https://github.com/haxtheweb/issues/security/advisories/new. If you'd like to talk it through first, reach the core team privately on [Discord](https://discord.gg/aCGxmRHEJP) or at hax@psu.edu.
