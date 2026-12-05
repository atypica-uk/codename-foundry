[**@atypica/foundry**](../README.md)

***

[@atypica/foundry](../README.md) / HostCaptureOptions

# Interface: HostCaptureOptions

Options for the one-shot capture sandbox used by embedded and client modes.

## Properties

### containerCommand?

> `optional` **containerCommand?**: `string`

The container CLI executable; defaults to `docker`.

***

### image?

> `optional` **image?**: `string`

The image running the capture CLI; defaults to the locally built isolated image.

***

### timeoutMs?

> `optional` **timeoutMs?**: `number`

The total capture timeout inside the container; defaults to 15 seconds.
