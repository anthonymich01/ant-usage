# ant-usage

A Claude Code plugin that adds a row above the prompt box showing your plan usage and context fill:

![ant-usage screenshot](assets/screenshot.png)

- **5h** and **7d**: thin bars of how much of each plan window is used, with a clock icon and the time until it resets.
- **ctx**: a ring that fills clockwise as the context grows toward auto-compaction (or toward the full window when auto-compaction is off).

Each figure goes green → yellow → orange → red at 50%, 75% and 90%. The band shows as soon as a chat opens: the plan windows start from the last reading any session saw (a window whose reset has passed reads 0%), and the context ring starts empty. Plan windows show only on a Claude subscription. Figures update after every response; the countdowns tick each minute.

It draws on VS Code, the desktop app and the terminal (the terminal shows cell bars and "resets in" text, since it cannot draw SVG).

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install ant-usage --marketplace anthonymich01/ant-usage
```

Answer `y` to add the marketplace, then choose the user scope.

From a shell:

```
claude plugin install ant-usage --marketplace anthonymich01/ant-usage
```

In the desktop app, where `/plugin` does not run: click **+** next to the prompt box, then **Plugins**, **Add marketplace** with `anthonymich01/ant-usage`, then **Add plugin**.

## Tweaking

The thresholds, colours and sizes are constants at the top of `hooks/register.tsx`: `SEVERITY_SCALE`, `BAR_PX`, `RING` and `ICON`.

## Tests

```
claude plugin test .
```

## License

[MIT](LICENSE) © Anthony M.
