/**
 * @deprecated Compatibility shim. The story-pilot Feishu Project client lives in
 * `./feishu-project.js`; this module keeps older imports resolving.
 */
import { FeishuProjectClient } from './feishu-project.js';

export * from './feishu-project.js';
/** Legacy class name kept for backwards-compatible imports. */
export { FeishuProjectClient as FeishuMcpClient };
/** Marker so the shim module is not completely empty for coverage tooling. */
export const FEISHU_MCP_SHIM_VERSION = 1;
