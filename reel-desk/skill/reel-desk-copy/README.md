# Reel Desk copy: a Claude skill

A bonus for Reel Desk owners. It gives Claude a routine for turning a Reel Desk export into posting copy:
an on-screen hook, a title, a caption and hashtags for every clip, written from what is said in that clip,
checked against length limits and saved as a posting sheet (CSV for schedulers, Markdown to read).

Reel Desk itself never uses AI and never goes online. This skill is optional and runs in Claude, so the
report you give it (clip times, titles and the transcript of each clip) is shared with Claude. The videos are not.

## Install
- **Claude apps (claude.ai, desktop):** add `reel-desk-copy-skill.zip` as a custom skill in Claude's settings
  (the Skills section under capabilities; menu names can change between versions). Code execution must be on.
- **Claude Code:** copy the `reel-desk-copy` folder into `~/.claude/skills/` (or a project's `.claude/skills/`).

## Use
1. In Reel Desk, render your clips, then **Exports → Download ZIP** (or **Report → JSON**).
2. Give Claude the ZIP or `report.json` and ask, for example:
   "Write posting copy for these clips. Audience: small business owners. Tone: plain. End with a question."
3. Claude returns `posting-sheet.md` and `posting-sheet.csv`. Edit before posting.

Tip: import subtitles (SRT/VTT) or use local transcription in Reel Desk first; without a transcript Claude
has to ask you what each clip is about.

`examples/` holds a real run on the bundled sample video. The scripts need only Python 3.10+.
