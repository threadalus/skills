---
name: layout
description: "Layout rules with numbers: spacing scale, max widths, grids, alignment, tap targets, button and form sizes, hierarchy. Use for /layout or when building, restyling, or reviewing any screen or component."
---

# Layout

Lay out a screen from these numbers.
They are defaults in px.
Use pt on iOS and dp on Android.
For a dense interface, scale the whole set down.
For a roomy one, scale it up.
Keep the ratios.

The numbers and the failure examples come from the layout article at https://x.com/isaacdsign/status/2132899493947269622.

## 1. Set the scale before you place anything

- Spacing values: 4, 8, 12, 16, 24, 32, 48, 64, 96, 128.
  Use no other value.
- The step grows with the value.
  It is 4 up to 16, 8 up to 32, 16 up to 64, and 32 up to 128.
- Store the scale as tokens.
  Write a token, never a raw number.
- When a gap looks wrong, move one step on the scale.
  From 24, go to 32, not 20.
- If the repo has a style linter, add a rule that rejects spacing off the scale.

## 2. Frame the page

- Columns: 12 on desktop, 8 on tablet, 4 on phone.
- Side margins: 16 on phone, 24 to 32 on tablet.
- Gutters: 16 on phone, 24 on desktop.
- Below 600 wide, use one column, 16 side margins, a full-width main button, and half the section spacing.
- Never shrink a desktop grid onto a phone.
  Three cards across at 390 wide is the failure.
- Cap every width.

| Element | Max width |
| --- | --- |
| Body text at 16 to 18 | 600 to 700, about 65 characters a line |
| Form | 400 to 560 |
| Dialog | 560 |
| Page content | 1200 to 1280, centered |
| Sidebar | Fixed 240 to 280 |

## 3. Space by relationship

| Between | Gap |
| --- | --- |
| Parts of one component, such as an icon and its label | 4 to 8 |
| Related items, such as fields, list rows, and cards | 12 to 24 |
| Groups | 32 to 48 |
| Page sections | 64 to 128, half on phone |

A typical page uses 8 inside a row, 16 between rows, 32 between groups, and 64 between sections.

- Make the gap between groups at least twice the gap inside them.
  A label sits 8 from its own field and 24 from the field above.
  Equal gaps on both sides of a label are the failure.
- Make a container's padding at least as large as the gaps inside it.
  Cards take 16 to 24 on phone and 24 to 32 on desktop.
  A card with 12 padding around 16 gaps is the failure.
- To separate two things, add space.
  If space is not enough, change the background.
  If that is not enough, add a border.
  Never use two of these at once.
- A bordered card that holds a divider and a bordered box around every row is the failure.
  The fix is the same rows on one background, separated by space.

## 4. Align

- Left-align text.
  Center only standalone text of three lines or fewer, such as a hero headline or an empty state.
- Count the distinct left edges on the screen.
  Remove every edge you can.
  On a profile card, the avatar, the field labels, and the button share one edge.
  The name and the role share a second.
- In tables, left-align text and right-align numbers.
  Align each header with its column.
  Use tabular figures.
- Keep one count of decimal places per column.
  Write `$85.50` under `$1,200.00`, never `$85.5` under `$1,200`.
- When exact centering looks wrong, move the element until it looks right.
  A play triangle in a circle sits slightly right of center.

## 5. Size components

- Tap target: 44 by 44 minimum, with 8 between targets.
  Pad a smaller icon invisibly to reach 44.
  Tap areas the size of a 20 icon that touch each other are the failure.
- Button padding: 12 vertical and 24 horizontal.
  With an icon, use 16 on the icon side and 24 on the text side.
- Button heights: 32, 40, and 48.
  On touch screens, the tap area of a 32 or 40 button still reaches 44.
- A button and an input in one row share a height.
- Forms: one column.
  Put each label above its field with a 4 to 8 gap.
  Leave 16 to 24 between fields and 32 to 48 between groups of fields.
  A payment form uses 8, 16, and 32.
- Size a field to its content.
  An email field is wide, a card number is narrower, and expiry and CVC are short enough to share a row.
- Put the main button under the last field, on the field's left edge.
  Make it full width on phone.
- Nested corners: the inner radius equals the outer radius minus the padding between them.
  A card with a 24 radius and 8 padding holds an image with a 16 radius.

## 6. Set the hierarchy

- One filled primary button per screen.
  Every other action is outlined, tinted, or plain text.
  Two filled buttons side by side are the failure.
  Make `Save draft` plain text beside a filled `Publish`.
- Two container levels at most: the page and a card.
  A bordered box inside a bordered box inside a card is the failure.
  Give each block a small heading and separate the blocks with space or one divider.
- Fix image ratios at 1:1, 4:3, or 16:9.
  Show a placeholder when an image is missing.
- Cut a title off after two lines and an author or meta line after one, each with an ellipsis.

## 7. Check the rendered screen

Render the screen.
Never judge layout from code.

1. Capture it at 390, 768, and 1440 wide.
2. Blur each capture until the text is unreadable.
   The first thing you notice must be the most important thing on the screen.
   On a revenue card, that is the revenue figure.
   If several things compete, tone down all but one.
3. Load the extremes: a very long name, a one-word title, a missing image, zero items, and a thousand items.
   Fix every case that breaks.
4. Measure the tap targets.
   Confirm that every spacing value is on the scale.

**Reply:** the three captures, each rule you broke on purpose with the reason, and each content extreme with its result.
