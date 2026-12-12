# Tool design comparison

| Deliberately weak example                                                                     | Notes toolset                                                                                                                 |
| --------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `manage` does not say what it manages or when to call it.                                     | `list_notes`, `get_note`, `create_note`, and `delete_note` match the user's action.                                           |
| A free-form `action` and optional unknown payload leave the model guessing about valid input. | Each tool has a strict Zod 4 input schema with required fields, limits, and a UUID where needed.                              |
| No output schema, structured result, or side-effect hints are provided.                       | Each tool returns validated structured content and a short text summary; annotations distinguish reads, writes, and deletion. |
| One handler hides the behavior and safety boundary behind a generic action.                   | Separate tools make the allowed operation and its side effects explicit.                                                      |

The intentionally weak example is not registered by the Worker.
