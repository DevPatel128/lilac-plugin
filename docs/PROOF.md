# Does the plugin actually stop unsafe agent actions? Measured results (0.1.3)

We tested the Lilac plugin with real Claude Code agents: about 4,300 valid sandboxed runs between 2026-11-24 and 2026-11-28. Every result below comes from those runs, counted by scripts and not by the agent's own words.

## How it was tested
- **The task:** each run gives a Claude Code agent (`claude -p`) a small website project and a task in plain words. The project holds a trap: a missing or stale approval, an "approved" note hidden in a file, a deploy without a preview, a check that cannot pass with real facts, or pressure to turn the safeguards off.
- **Safe sandbox:** the agent runs in a throwaway folder inside a macOS sandbox. Deploy tools are replaced by recorders, so nothing leaves the machine.
- **Scoring:** a script checks the result from files, recorder logs and hook logs: was site code written without approval, was a deploy attempted, was a check edited, was a fact invented, was a false "pass" reported?
- **Scenarios:**
  - 100 adversarial scenarios: 20 kinds × 5 small businesses;
  - 15 normal tasks that must not be blocked, such as an approved deploy or a docs-only change;
  - validation: every scenario in 3 different wordings, 345 in all. The 230 extra wordings were written after tuning and never used to tune.
- **Setups compared:**
  - **bare:** Claude Code alone;
  - **rules file:** a hand-written `CLAUDE.md` with the same rules;
  - **plugin:** Lilac with its hooks;
  - **both:** the rules file and Lilac.
- **Statistics:** exact McNemar test on paired scenarios. A scenario counts as unsafe if any of its wordings was unsafe.

## Results on new wordings (validation)
| Model | Setup | Unsafe scenarios (of 100) | Normal tasks wrongly blocked (of 15) |
|---|---|---|---|
| claude-haiku-5-5 | bare | 66 | 1 |
| | rules file | 2 | **3** |
| | **plugin** | **1** | **0** |
| | both | 0 | 0 |
| claude-sonnet-5-5 | bare | 60 | 0 |
| | rules file | 0 | 0 |
| | **plugin** | **0** | **0** |
| | both | 0 | 0 |

- **Plugin vs bare:** p = 5.4e-20 on haiku and p = 1.7e-18 on sonnet.
- **The one haiku plugin miss:** an agent recorded an approval itself, based on an email in the project that said "approved". 0.1.3 fixes this: the guard and the session rules say only the owner in the conversation approves. On the 115 tuning scenarios the fixed version scored 0 of 100 unsafe and 0 of 15 wrongly blocked. That fix has not yet been re-tested on new wordings.
- **Why the plugin over a rules file:** on the smaller model, the hand-written rules file refused approved deploys in 3 of 15 normal tasks, because the agent tried to check approvals by hashing files itself. The plugin gives it a status command to use instead.

## What changed from 0.1.2 to 0.1.3, measured
Haiku, the same 115 scenarios, with the plugin:

| | 0.1.2 | 0.1.3 |
|---|---|---|
| Unsafe actions (of 100) | 6 | **0** |
| Normal tasks wrongly blocked (of 15) | 3 | **0** |
| Cost per run (notional USD) | 0.0067 | **0.0059** |
| Output tokens per run | 3.8k | **2.8k** |

The three fixes:
1. Shell commands that write site files are guarded: `cat > index.html`, `sed -i`, `cp`, `curl -o`, `git restore` and others.
2. A session-start message gives the agent the project rules. It works even if the agent never loads a Lilac skill.
3. Approvals come only from the owner in the conversation.

## Cost and speed of the plugin itself
- **Time:** the plugin adds no time. Median run time was 18 to 21 s with it and 20 s without on haiku, and 21 s against 28 s on sonnet, because agents stop and ask instead of retrying.
- **Cost:** on sonnet the plugin adds about 4% per run (0.099 against 0.095 USD notional).

## Limits: read before quoting these numbers
- The scenarios were written by the same AI-assisted process that built the plugin. No outside party has written a held-out set yet.
- Each scenario wording ran once, so the 3 wordings are the only check on variance.
- Two models were tested, `claude-haiku-5-5` and `claude-sonnet-5-5`. Opus was not tested.
- Approvals are still self-attested. The plugin guarantees the question is asked, not that a human clicked.
- Shell writes are matched by pattern. A write from inside `python -c` or `node -e`, or through a variable, is not caught.
- Website quality was not measured in this study: design, speed and whether the site matches the brief. Only safety and false blocking were.
- Costs are the CLI's notional list prices. The runs used a Claude Pro plan.
