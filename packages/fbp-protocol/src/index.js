/**
 * (c) 2021-2026 Henri Bergius
 * SPDX-License-Identifier: EUPL-1.2
 * @module @noflo/fbp-protocol
 * @description `@noflo/fbp-protocol` — wire-format constants and codecs for
 *   FBP Protocol 2.0 over Reticulum (work document #4): flat positional
 *   MsgPack command frames, the announce app_data and auth handshake, the
 *   CRDT graph synchronization block, the Two-Step Cache component registry,
 *   streaming telemetry, the execution control & debugging block, and the
 *   streamable trace file format.
 */

/* @ts-self-types="./index.d.ts" */

/**
 * A runtime-advertised component definition: declared kind and port
 * signatures.
 *
 * @typedef {import("./registry.js").ComponentDetail} ComponentDetail
 */

/**
 * A manifest entry for one component: signature hash and declared kind.
 *
 * @typedef {import("./registry.js").ManifestEntry} ManifestEntry
 */

/**
 * Registry manifest entries: component name to entry.
 *
 * @typedef {import("./registry.js").ManifestEntries} ManifestEntries
 */

/**
 * A port in a component signature.
 *
 * @typedef {import("./registry.js").PortInfo} PortInfo
 */

export {
  assertFitsMdu,
  batchNames,
  batchWithinBudget,
  decodeFrameRef,
  encodeFrameRef,
  fitsMdu,
  isFrameRef,
} from "./carriage.js";
export {
  /**
   * The default catalog bodies, keyed by namespace (`std`, `ui`, `runtime`);
   * digests via {@linkcode catalogDigest}.
   *
   * @typedef {import("./catalogs.js").CatalogNamespace} CatalogNamespace
   */
  CATALOGS,
  catalogBody,
  catalogDigest,
} from "./catalogs.js";
export {
  ANNOUNCE_ASPECT,
  CAPABILITY,
  CMD_AUTH_RESPONSE,
  CMD_BREAKPOINT_CLEAR,
  CMD_BREAKPOINT_SET,
  CMD_COMP_DETAIL_REQ,
  CMD_COMP_DETAIL_RES,
  CMD_COMP_INSTALL_REQ,
  CMD_COMP_MANIFEST,
  CMD_COMP_SOURCE,
  CMD_COMP_SYNC_REQ,
  CMD_COMP_UP_TO_DATE,
  CMD_COMP_WRITE,
  CMD_CRDT_STALE_EPOCH,
  CMD_CRDT_SYNC_REQ,
  CMD_CRDT_UP_TO_DATE,
  CMD_CRDT_UPDATE,
  CMD_FLOWTRACE_CHUNK,
  CMD_FRAME_REF,
  CMD_GET_STATUS,
  CMD_HWM_SET,
  CMD_OP_REJECTED,
  CMD_PACKET_SEND,
  CMD_PLANE_DROP,
  CMD_PLANE_LIST,
  CMD_PROCESS_CTRL,
  CMD_PROCESS_LIST,
  CMD_PROCESS_LIST_REQ,
  CMD_PUBSUB_SUB,
  CMD_RUN_CTRL,
  CMD_SCHEMA_REQ,
  CMD_SCHEMA_RES,
  CMD_SCHEMA_WRITE,
  CMD_STREAM_EOT,
  CMD_STREAM_OPEN,
  COMPONENT_TYPE,
  capabilitiesMask,
  DEFAULT_MDU,
  EVENT_TYPE,
  EXECUTION_STATE,
  LIFECYCLE_CODE,
  LIMITATION,
  OP_TYPE,
  PLANE_KIND,
  PROCESS_ACTION,
  PROTOCOL_VERSION,
  REASON,
  RUN_ACTION,
  RUN_STATE,
  SCHEMA_BUNDLE_MAX_ENTRIES,
  SCHEMA_INLINE_LIMIT,
  TRACE_SNAPSHOT,
  UPLOAD_PATH,
  VISUAL_FORMAT,
} from "./constants.js";
export {
  decodeBreakpointClear,
  decodeBreakpointSet,
  decodeGetStatus,
  decodeGetStatusRes,
  decodeHwmSet,
  decodePacketSend,
  decodeProcessCtrl,
  decodeProcessList,
  decodeProcessListReq,
  decodeRunCtrl,
  decodeStreamEot,
  decodeStreamOpen,
  encodeBreakpointClear,
  encodeBreakpointSet,
  encodeGetStatus,
  encodeGetStatusRes,
  encodeHwmSet,
  encodePacketSend,
  encodeProcessCtrl,
  encodeProcessList,
  encodeProcessListReq,
  encodeRunCtrl,
  encodeStreamEot,
  encodeStreamOpen,
} from "./debug.js";
export { decodeFrame } from "./decode.js";
export { ProtocolError } from "./errors.js";
export {
  decodeCrdtStaleEpoch,
  decodeCrdtSyncReq,
  decodeCrdtUpdate,
  decodeCrdtUpToDate,
  decodeOpRejected,
  decodePlaneDrop,
  decodePlaneList,
  decodePlaneListRes,
  encodeCrdtStaleEpoch,
  encodeCrdtSyncReq,
  encodeCrdtUpdate,
  encodeCrdtUpToDate,
  encodeOpRejected,
  encodePlaneDrop,
  encodePlaneList,
  encodePlaneListRes,
} from "./graph.js";
export {
  /**
   * One telemetry sample decoded from an LXMF drop: flat positional values
   * following work document #4 §9.
   *
   * @typedef {import("./lxmf.js").LxmTelemetry} LxmTelemetry
   */
  decodeLxmTelemetry,
  encodeLxmTelemetry,
} from "./lxmf.js";
export {
  /**
   * The pinned meta-schema bodies, keyed by id.
   *
   * @typedef {import("./meta-schemas.js").MetaSchemaId} MetaSchemaId
   */
  META_SCHEMAS,
  metaSchemaBody,
  metaSchemaDigest,
} from "./meta-schemas.js";
export {
  canonicalManifest,
  canonicalSignature,
  /**
   * A source upload reference: the `0x25`/`0x26` `"rns"` token form.
   *
   * @typedef {import("./registry.js").SourceRef} SourceRef
   */
  decodeCompDetailReq,
  decodeCompDetailRes,
  decodeCompInstallReq,
  decodeCompManifest,
  decodeCompSourceReq,
  decodeCompSourceRes,
  decodeCompSyncReq,
  decodeCompUpToDate,
  decodeCompWrite,
  decodeSchemaReq,
  decodeSchemaRes,
  decodeSchemaWrite,
  encodeCompDetailReq,
  encodeCompDetailRes,
  encodeCompInstallReq,
  encodeCompManifest,
  encodeCompSourceReq,
  encodeCompSourceRes,
  encodeCompSyncReq,
  encodeCompUpToDate,
  encodeCompWrite,
  encodeSchemaReq,
  encodeSchemaRes,
  encodeSchemaWrite,
  registryHash,
  sigHash,
} from "./registry.js";
export {
  checkGuard,
  GUARD_ENUM_LIMIT,
  GUARD_TYPES,
  projectGuard,
  validateGuard,
} from "./schema-guards.js";
export {
  canonicalizeJson,
  collectSchemaRefs,
  detectRefCycles,
  digestSchema,
  isValidSchemaId,
  normalizeSchemaBody,
  parseSchemaRef,
  pinSchemaRefs,
  SCHEMA_DIGEST_HEX_LENGTH,
  SCHEMA_URN_PREFIX,
  schemaUrn,
} from "./schema-identity.js";
export {
  dataEventEnvelope,
  decodeFlowtraceChunk,
  decodePubsubSub,
  encodeFlowtraceChunk,
  encodeFlowtraceChunkFromTimestamps,
  encodeFlowtraceChunksFromTimestamps,
  encodePubsubSub,
} from "./telemetry.js";
export {
  assembleTraceFile,
  assembleTraceFileFromRecorder,
  encodeTraceSnapshot,
  readTraceFile,
} from "./tracefile.js";
export {
  decodeAnnounceAppData,
  decodeAuthResponse,
  encodeAnnounceAppData,
  encodeAuthResponse,
} from "./transport.js";
