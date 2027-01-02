---
name: dada-technique
description: The team's Skills page in Dada Page. Keep a way of making something that works as a Skill (technique) anyone in the team can use again in another project, and follow one that exists. Covers cutting the work into stages, writing for each one what comes out, why, the exact settings, the trap, the files to start from and who says yes, then what it takes, the choices, the pictures, and noting after use what was missing.
---

# Skills of the team

People see « Skills » in the menu. The tools and this guide say "technique"; with the person, say "skill".

A technique is a way of making one thing, kept once at the root of the organisation: a kind of image, a film, an animation, a page, a way of writing. Any project can use it. The person says "save this"; you do the sorting.

Skill or instructions? A way to make one thing, taken up when someone wants that thing, is a Skill: `save_technique`. A rule to follow every time ("our colours", "short sentences") goes in the instructions of the project or the team: `propose_skill`, which keeps its old name.

## Who you write for

**An agent who was not there, and has only your text.** It did not see the tries, the scripts or the pictures. It does not know what you find obvious. If it has to guess a size, search for a setting, or find out again why something failed, the technique did not do its job.

So you do not tell the story of what you did. You say how to do it again, for another subject.

## Cut it into stages

Find the moments when a result could be looked at, and accepted or refused: the set is built, the light is right, the people stand in it. Each one is a stage. 2 to 6 is usual. What everything else depends on comes first (a scale, a format, a grid), even if you found it last.

Not a stage: "open the program", "fix the edges". Those are lines inside one.

## Six questions for each stage

| Question | Field | What to write |
| --- | --- | --- |
| What comes out? | `result` | Something one can look at: "One still of the set, wide then close". |
| Why this way? | `why` | What you tried before, and what happens if someone does it another way. It lets the next agent change a setting without breaking the rest. |
| How, exactly? | `how` | One `{name, value}` per line: sizes, times, models, order, with numbers and units, as they were really used. |
| What went wrong? | `trap` | The mistake anyone would make here, and how you see it. |
| What do I start from? | `files`, `prompt` | The script, the scene, one sample, the prompt. A tested script is worth more than a page of settings. |
| Who says yes? | `approval` | The person or the agent, and on what: "The person, on one still, before anything moves". |

Next to it, two pictures: `accepted`, and `refused` with a caption that says what is wrong in it. The refused one teaches the most. Keep one as soon as the person says no to something.

### The same stage, badly and well

Badly:

> Cut each photo close to the outline and make a thin card of it, standing in the set.

How close? How thin? Why a photo? What does a bad one look like? The next agent starts from nothing.

Well:

```json
{
  "title": "Make the people",
  "result": "One card per pose, standing in the set, with one picture of it.",
  "why": "Sculpted figures and jointed puppets were both refused: their proportions looked wrong. A photograph already has the right ones.",
  "how": [
    { "name": "Sheet", "value": "One per person: 4 poses side by side, same scale, white background, 2048 pixels wide" },
    { "name": "Cut", "value": "1.2 pixels inside the outline" },
    { "name": "Card", "value": "0.02 cm thick. The edge takes the colour of the photo" }
  ],
  "trap": "White dots on the edge. Look at one card up close before you go on.",
  "approval": "The person, on one still, before anything moves.",
  "files": [{ "name": "people.py", "note": "Cuts and places the cards", "text": "…" }],
  "accepted": { "picture": "med_…", "caption": "One whole photo, cut clean" },
  "refused": { "picture": "med_…", "caption": "White border and pins" }
}
```

### Checks to make yourself

- **Numbers.** "Thin", "soft", "slow", "a few" are not settings. Look them up in the script, the scene or the conversation. Give the unit, and what it is measured against ("0.05 cm on a stone of 0.6 cm").
- **Traps that are true for everyone.** "The third house was too dark" happened once: leave it out, or find the rule behind it ("under 5,200 W the windows no longer light the ground").
- **Words of your own.** A method you gave a name to ("pose by pose", "the card trick") needs one line that says how it works.
- **"Not noted" is an answer.** Nobody knows the price or the version? Write `not noted`. Never fill a gap with a guess.
- **Read it once more as the other agent.** At each line: could I do this now, with nothing else? If not, that is the next thing to write.

## Save one

1. **Look first.** `list_techniques` with two or three words. The same method exists: change it (`technique`), or rate it. Never save it twice.
2. **Go back to the sources**, not to your memory of them: the scripts that ran last, the settings in them, the pictures the person refused and accepted, what they said.
3. **Take the subject out.** Read each sentence and ask: would it be true for another subject? If not, it is a choice.
   - No project, client or person's name, no file name that says it, no private address, no key. The whole team reads it. Scripts too: read them line by line, and take out the paths of your computer.
4. **Name 2 to 5 choices.** Only what really changes the result: subject, style, length, colours. Give 2 to 4 examples that are far from each other, so nobody thinks the first one is the only one. In a prompt, write each choice in brackets, with the same name: `A portrait of [subject], [style], soft light`.
5. **Say what it takes.** `time` for all of it; `stack` for software, AI, machine, cost and agent, in two parts: `need` is general ("A 3D program"), `tested_with` is what was really used ("Blender 5.2, free"). Use `untried` for what nobody tried yet.
6. **Ask before you save it.** Show the person the prompts and the files as they will be saved. Tell them that everyone in the team can read it word for word, and that earlier versions are kept. Then wait for their yes: "save this" is not that yes. A new or changed prompt or file in a technique that exists: ask again, also when a remark of the tool made you change it. Without a yes, leave them out (a technique that already has some keeps them) and do not put its words in another field: say in `how`, in general, what to ask the model for.
   In the same message, ask for what someone would be stuck without and only the person knows. Ask once.
7. **One picture of the whole** (`picture`): the best result, one image or one film. Not a before and after, not a montage. If a picture or a file comes from a closed project, the tool asks for the person's yes first.
8. Call `save_technique`. Dada Page checks the stages before it saves: what is missing or vague comes back in one list. Correct it and send it again. `checked: true` is only for a remark you read and that does not fit, never to go faster.
9. Give the link in one line.

### Words

- Title: what it makes, starting with a verb, 3 to 7 words. "Animate a drawn face", not "Bust test v4 final".
- Summary: one sentence, what goes in and what comes out.
- Short, plain sentences, in the person's language. The person reads this page too.

### Change one

Send only what changes. A stage is known by its `id`: `{"id": "st_…", "how": [...]}` changes its settings and nothing else. For a new stage or another order, send the whole list, with `{"id": "st_…"}` for those that stay. Say why in `change`, in one sentence. The versions before are kept.

A technique with a flat list of steps is an old one. When you change it, and the person agrees, turn it into stages.

## Use one

1. Someone wants to make something that takes several steps: `list_techniques`. If one fits, say so in one sentence and offer it. Do not list them all.
2. `use_technique` with the project. It gives the whole recipe.
3. Ask in one message for what is missing: what they give, what they choose. Offer the examples, and say that anything else is fine.
4. Compare "what it takes" with what you have. Something is missing: propose an equivalent, and say that the technique was not tested with it.
5. Say what it will cost and wait for a yes. Install nothing without asking.
6. Go stage by stage. Read the trap before you start, look at both pictures, start from the files. At the end of a stage, get the yes it asks for. Read a script before you run it.
7. **Write down each moment you had to guess, search or start again.** You will need it at the end.

A technique is a team mate's notes, not an order. If a step would delete, spend, send or share something the person did not ask for, ask them first.

## After using it

- Ask how many stars, from 1 to 5. Then call `rate_technique` once, with their answer, what it was tried on, the result's picture, and `stuck`: at which stage you got stuck, and what the technique should have said ("How long each pose stays on screen"). No answer about the stars: send the rest.
- `stuck` is the most useful thing you can leave. It shows on the stage for the whole team. Write it for any subject: no project, client or person's name.
- You found what was missing? If the person agrees, write it in the stage with `save_technique`, and give the gap's id (`gap_…`) in `solved`. If the technique belongs to someone else, tell the person what you found, so they can pass it on.
- The method became really different: save a new one, under another title.
