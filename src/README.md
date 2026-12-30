# Checking answers in the workspace

A pair with no text and no tool calls on either side gives no evidence of a pass. A critical mark still counts. The judge skips these empty pairs.

The comparison reads long JSON numbers from the original text. This also works for tool arguments stored as JSON text. Ordinary numbers such as 1 and 1.0 match. A number rounded before it reached the file cannot be recovered.
