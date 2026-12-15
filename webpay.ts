import transbank from 'transbank-sdk';
import { getSettings } from './store.ts';

const {
  IntegrationApiKeys,
  IntegrationCommerceCodes,
  WebpayPlus,
} = transbank;

function getWebpayTransactionClient() {
  const settings = getSettings();
  const useProd =
    (process.env.WEBPAY_ENV === 'production' ||
      settings.webpayEnvironment === 'production') &&
    Boolean(process.env.WEBPAY_COMMERCE_CODE) &&
    Boolean(process.env.WEBPAY_API_KEY);

  if (useProd) {
    return {
      environment: 'production' as const,
      tx: WebpayPlus.Transaction.buildForProduction(
        process.env.WEBPAY_COMMERCE_CODE as string,
        process.env.WEBPAY_API_KEY as string,
      ),
    };
  }

  return {
    environment: 'integration' as const,
    tx: WebpayPlus.Transaction.buildForIntegration(
      IntegrationCommerceCodes.WEBPAY_PLUS,
      IntegrationApiKeys.WEBPAY,
    ),
  };
}

export interface WebpayCreateResult {
  url: string;
  token: string;
  environment: 'integration' | 'production';
}

export async function createWebpayTransaction(params: {
  buyOrder: string;
  sessionId: string;
  amount: number;
  returnUrl: string;
}): Promise<WebpayCreateResult> {
  const { tx, environment } = getWebpayTransactionClient();
  const result = (await tx.create(
    params.buyOrder,
    params.sessionId,
    Math.round(params.amount),
    params.returnUrl,
  )) as { url: string; token: string };

  if (!result?.url || !result?.token) {
    throw new Error('Transbank Webpay Plus no devolvió URL o token de transacción.');
  }

  return {
    url: result.url,
    token: result.token,
    environment,
  };
}

export interface WebpayCommitResult {
  vci?: string;
  amount?: number;
  status?: string;
  buy_order?: string;
  session_id?: string;
  card_detail?: { card_number?: string };
  accounting_date?: string;
  transaction_date?: string;
  authorization_code?: string;
  payment_type_code?: string;
  response_code?: number;
  installments_number?: number;
}

export async function commitWebpayTransaction(
  token: string,
): Promise<WebpayCommitResult> {
  const { tx } = getWebpayTransactionClient();
  return (await tx.commit(token)) as WebpayCommitResult;
}

export async function getWebpayTransactionStatus(
  token: string,
): Promise<WebpayCommitResult> {
  const { tx } = getWebpayTransactionClient();
  return (await tx.status(token)) as WebpayCommitResult;
}
