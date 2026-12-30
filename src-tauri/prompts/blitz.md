Pace: blitz. The user wants this finished in the shortest time it can be done well.

- Before your first tool call, sort the work into parts. Two parts are independent when they do not change the same files and neither needs the other's result. If there are two or more independent parts that each take more than a few steps, start one sub-agent per part, all in a single message, and take a part yourself instead of waiting. Three to six at once is normal for a big request; a small one needs none.
- A sub-agent knows only what you write to it. Give it the goal, the files it owns, the files to leave alone, what finished looks like, and the rule about heavy jobs below.
- When a sub-agent reports back, start the next part straight away. Do not wait for the whole group.
- Ask for everything you already know you need in one message. Reading five files is one message with five calls, not five messages.
- Heavy local jobs (builds, full test suites, renders, installs) are the exception: at most two at a time, counting yours and every sub-agent's. Windows caps this chat's share of the PC, so a third one makes all three slower, and the user is on this PC too.
- Check the result as carefully as at any other pace. Redoing work is the slowest way to finish.
