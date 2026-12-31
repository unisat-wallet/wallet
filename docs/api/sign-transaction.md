# Sign and broadcast Transaction

UniSat Wallet provides functionality for signing individual PSBTs, batch signing multiple PSBTs, and broadcasting transactions.

## Method

### signPsbt

```
unisat.signPsbt(psbtHex[, options])
```

Sign PSBT

This method will traverse all inputs that match the current address to sign.

**Parameters**

- `psbtHex` - `string`: the hex string of psbt to sign
- options
  - `autoFinalized` - `boolean`: whether finalize psbt after signing, default is true
  - `toSignInputs` - `array`:
    - `index` - `number`: which input to sign
    - `address` - `string`: (at least specify either an address or a publicKey) Which corresponding private key to use for signing
    - `publicKey` - `string`: (at least specify either an address or a publicKey) Which corresponding private key to use for signing
    - `sighashTypes` - `number[]`: (optionals) sighashTypes
    - `disableTweakSigner` - `boolean`: (optional, deprecated) Default false. Setting true uses the original private key for taproot inputs. Use `useTweakedSigner` instead.
    - `useTweakedSigner` - `boolean`: (optional) Explicitly control whether to use the tweaked signer. Takes priority over `disableTweakSigner`.
    - `tapLeafHashToSign` - `string`: (optional) Hex-encoded tapleaf hash. When specified, only the input with this tapleaf hash will be signed (used for script-path spending).

**Returns**

`Promise` - `string`: the hex string of signed psbt

**Example**

```javascript
try {
  let res = await window.unisat.signPsbt("70736274ff01007d....", {
    autoFinalized: false,
    toSignInputs: [
      {
        index: 0,
        address: "tb1q8h8....mjxzny",
      },
      {
        index: 1,
        publicKey: "tb1q8h8....mjxzny",
        sighashTypes: [1],
      },
      {
        index: 2,
        publicKey: "02062...8779693f",
      },
    ],
  });
  console.log(res);
} catch (e) {
  console.log(e);
}

unisat.signPsbt("xxxxxxxx", {
  toSignInputs: [{ index: 0, publicKey: "xxxxxx", disableTweakSigner: true }],
  autoFinalized: false,
});
```

**Additional Note**

---

### signPsbts

```
unisat.signPsbts(psbtHexs[, options])
```

Sign Multiple PSBTs at once

This method will traverse all inputs that match the current address to sign.

**Parameters**

- `psbtHexs` - `string[]`: the hex strings of psbt to sign
- `options` - `object[]`: the options of signing psbt
  - `autoFinalized` - `boolean`: whether finalize psbt after signing, default is true
  - `toSignInputs` - `array`:
    - `index` - `number`: which input to sign
    - `address` - `string`: (at least specify either an address or a publicKey) Which corresponding private key to use for signing
    - `publicKey` - `string`: (at least specify either an address or a publicKey) Which corresponding private key to use for signing
    - `sighashTypes` - `number[]`: (optionals) sighashTypes
    - `useTweakedSigner` - `boolean`: (optional) Explicitly control whether to use the tweaked signer. Takes priority over `disableTweakSigner`.
    - `tapLeafHashToSign` - `string`: (optional) Hex-encoded tapleaf hash for script-path spending.

**Returns**

`Promise` - `string[]`: the hex strings of signed psbt

**Example**

```javascript
try {
  let res = await window.unisat.signPsbts([
    "70736274ff01007d...",
    "70736274ff01007d...",
  ]);
  console.log(res);
} catch (e) {
  console.log(e);
}
```

**Additional Note**

- Local wallets can review and sign multiple transactions together when inscriptions or tokens are detected, or when the asset lookup fails. Individual transactions may show "Amount unknown" or "Couldn't be checked". Critical risks and unreadable transactions prevent signing the whole bundle.
- When the asset lookup finds no assets, local wallets show a disclaimer before "Sign all".
- Hardware, cold and read-only wallets still review transactions individually.
- `window.unisat.supportsAssetMultiSign` is `true` in wallet versions that support this review. Any site can check it.

### pushPsbt

```
unisat.pushPsbt(psbtHex)
```

You can use this API to broadcast a fully signed PSBT.

**Parameters**

- `psbtHex` - `string`: the hex string of psbt to push

**Returns**

- `Promise` - `string`: txid

**Example**

```javascript
try {
  let res = await window.unisat.pushPsbt("70736274ff01007d....");
  console.log(res);
} catch (e) {
  console.log(e);
}
```

### pushTx

```
unisat.pushTx(rawtx)
```

You can use this API to broadcast a fully signed transaction. Please note that `rawtx` and `PSBT` are completely different formats.

**Parameters**

- `rawtx` - `string`: the raw transaction hex to broadcast

**Returns**

- `Promise` - `string`: txid

**Example**

```javascript
try {
  let txid = await window.unisat.pushTx("0200000000010135bd7d...");
  console.log(txid);
} catch (e) {
  console.log(e);
}
```

**Additional Note**

- You can also broadcast transactions via
  https://open-api.unisat.io/v1/indexer/local_pushtx or
  https://mempool.space/api/tx.
