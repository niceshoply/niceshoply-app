// 隐私合规（REQ-APP-012）：隐私政策/条款链接、账号注销与数据导出入口。
// 契约当前未提供账号注销/数据导出端点，因此仅保留合规入口占位（不伪造 API 请求），详见 docs/ai/debt.md。

import type { AppConfig } from '../../platform/config';
import type { LinkingAdapter } from '../../platform/linking';

export interface LegalLinks {
  privacyPolicyUrl: string;
  termsUrl: string;
  supportUrl: string;
}

function assertHttpsUrl(url: string, label: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`${label}必须为 https 绝对地址`);
  }
  if (parsed.protocol !== 'https:') throw new Error(`${label}必须为 https 地址`);
  return parsed.toString();
}

/** 由启动配置生成隐私政策/服务条款/客服链接（强制 https）。 */
export function getLegalLinks(config: Pick<AppConfig, 'privacyPolicyUrl' | 'termsUrl' | 'supportUrl'>): LegalLinks {
  return {
    privacyPolicyUrl: assertHttpsUrl(config.privacyPolicyUrl, '隐私政策链接'),
    termsUrl: assertHttpsUrl(config.termsUrl, '服务条款链接'),
    supportUrl: assertHttpsUrl(config.supportUrl, '客服链接'),
  };
}

/** 在系统浏览器中打开法律/客服页面（只允许 https 链接）。 */
export async function openLegalPage(linking: Pick<LinkingAdapter, 'openUrl'>, url: string): Promise<void> {
  const safeUrl = assertHttpsUrl(url, '页面链接');
  await linking.openUrl(safeUrl);
}

export type ComplianceRequestType = 'account_deletion' | 'data_export';

export interface ComplianceRequestResult {
  requestType: ComplianceRequestType;
  status: 'unavailable' | 'submitted';
  message: string;
}

/**
 * 合规能力端口：未来契约提供端点后由 API 层实现并注入；
 * 当前默认实现缺失，入口返回“暂未开放线上办理”的占位结果。
 */
export interface CompliancePort {
  requestAccountDeletion(): Promise<void>;
  requestDataExport(): Promise<void>;
}

export interface ComplianceService {
  requestAccountDeletion(): Promise<ComplianceRequestResult>;
  requestDataExport(): Promise<ComplianceRequestResult>;
}

export const COMPLIANCE_UNAVAILABLE_MESSAGES: Readonly<Record<ComplianceRequestType, string>> = {
  account_deletion: '账号注销入口已保留：当前版本暂未开放线上办理，请联系客服或通过隐私政策页面提交申请',
  data_export: '数据导出入口已保留：当前版本暂未开放线上办理，请联系客服或通过隐私政策页面提交申请',
};

/** 合规服务：未注入端口时返回占位结果（不发起任何网络请求）。 */
export function createComplianceService(options: { port?: CompliancePort | null } = {}): ComplianceService {
  const port = options.port ?? null;
  const run = async (requestType: ComplianceRequestType): Promise<ComplianceRequestResult> => {
    if (!port) {
      return { requestType, status: 'unavailable', message: COMPLIANCE_UNAVAILABLE_MESSAGES[requestType] };
    }
    if (requestType === 'account_deletion') await port.requestAccountDeletion();
    else await port.requestDataExport();
    return { requestType, status: 'submitted', message: requestType === 'account_deletion' ? '账号注销申请已提交' : '数据导出申请已提交' };
  };
  return {
    requestAccountDeletion: () => run('account_deletion'),
    requestDataExport: () => run('data_export'),
  };
}
