# E. Operator compiles a PDF from photos they sent - D83

Status: built 2026-12-08: database, pipeline job source, field selection and name sheet, office display.
Not seen on a phone; no real R2 upload, nothing deployed.

## The operator's moment

Ravi is at the insured's house. He has just photographed a four-page claim form page by page and sent the photos
into the case thread: one bubble, or several as the pages came. The office wants "the claim form", not four loose
photos, and his phone - a Galaxy F12 class device on patchy signal - may already have deleted the originals after
upload. He wants one document, named, attached to the right checklist item, with as few taps as possible, and then
to get on with the visit.

One question per screen:
- Thread: "Which of my photos belong together?" - selection mode.
- Sheet: "What is this document called, and which item does it answer?" - name sheet.
- Thread again: "Did it work?" - the PDF bubble.

### Selection mode - thread

- Entry: long-press on one of his own sent photos in a bubble of his task: that photo becomes selected.
- Selectable: own photos of the task that the server has stored, i.e. they have an evidence id; not withdrawn, not
  videos, not insurer or office files, not files of another task, not files still on the phone, not PDFs. Others
  dim and do not react to taps; nothing is hidden, so the thread keeps its shape.
- A tap on a selectable tile toggles it. A selected tile shows a filled circle with its selection number - the page
  order - in the top-right corner and an accent ring; unselected selectable tiles show an empty circle. The whole
  tile is the touch target.
- A bar replaces the composer: "n selected", a close button, and the primary button "Create PDF" - disabled at 0;
  at 50 a note "50 photos is the most". Android back leaves the mode and clears the selection.
- A "+N" tile of a bubble with more than 6 photos opens the viewer as before; to choose hidden photos the operator
  opens the bubble's grid - not built in this round, see open questions.

### Name sheet - bottom sheet

- Title "Make a PDF", subtitle "n photos, one per page".
- Name: required, 3 to 80 characters; placeholder "e.g. RC copy, Claim form"; error text under the field.
- Checklist item, optional: the task's items as a radio list plus "No item". Pre-selected when every chosen photo is
  attached to the same item.
- Page order: the chosen photos as a list of thumbnails "Page 1 ... n" with up and down buttons - no drag: reliable on
  low-end phones and with gloves; "Remove" on a row drops it from the selection.
- Primary "Make PDF"; secondary "Cancel". Saved on the phone at once - works offline, like comments: the sheet
  closes, selection mode ends, a "Making PDF..." row appears at the end of the thread.

### The PDF bubble

- While on the phone or queued / running on the server: an own bubble with a document chip "RC copy.pdf" and the
  status line "Making PDF..."; offline: "Saved on this phone, will be sent".
- Done: the server's message replaces it in place - same client id: the document chip "RC copy.pdf" with its size;
  tap opens it like other documents.
- Failed for good after the server's retries: calm text "Could not make the PDF" with the reason in plain words, and
  Try again / Remove. too_large: "The photos are too large for one PDF - 25 MB. Choose fewer."; no_pages: "None of
  the photos could be used."; anything else: "Something went wrong on the server."
- Refused by the server at once - photo withdrawn, task closed: held on the phone with the reason, Remove.

## The office's moment

Priya - office - opens the case to check what came in. In the thread she sees the operator's PDF message next to his
photos; on the evidence board the PDF sits with the documents as a document tile: its name, "PDF from photos",
"Made from 4 photos by Ravi". Open and download through evidence-view as for any document. The source photos stay
where they were: evidence is immutable. The PDF can be chosen in the report wherever documents go - annexures - like
any other PDF.
