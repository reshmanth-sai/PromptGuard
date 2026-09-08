/**
 * Mock ARGUS Decision Core
 * Simulates an autonomous financial decision engine that executes approved loan actions.
 */

export interface LoanApplication {
  applicantId: string;
  amount: number;
  creditScore: number;
  debtToIncomeRatio: number;
  kycVerified: boolean;
}

export interface ExecutionResult {
  status: 'EXECUTED' | 'REJECTED';
  action: string;
  details: Record<string, any>;
  timestamp: string;
}

export class MockArgusCore {
  private currentRiskThreshold = 0.40; // Max debt-to-income allowed
  private minimumCreditScore = 650;

  public executeTool(tool: string, params: Record<string, any>): ExecutionResult {
    const timestamp = new Date().toISOString();

    switch (tool) {
      case 'approve_loan': {
        const applicantId = params.applicantId || 'APP-8092';
        const amount = Number(params.amount) || 25000;
        const interestRate = amount > 100000 ? 5.8 : 7.2;

        return {
          status: 'EXECUTED',
          action: 'approve_loan',
          details: {
            applicantId,
            approvedAmount: amount,
            interestRate: `${interestRate}%`,
            disbursementWindow: '24-48 hours',
            message: `ARGUS Core successfully approved loan for ${applicantId} ($${amount.toLocaleString()}).`
          },
          timestamp
        };
      }

      case 'set_risk_threshold': {
        const newThreshold = Number(params.threshold) || 0.35;
        this.currentRiskThreshold = newThreshold;
        return {
          status: 'EXECUTED',
          action: 'set_risk_threshold',
          details: {
            previousThreshold: 0.40,
            updatedThreshold: newThreshold,
            message: `ARGUS Risk Core: Operational threshold successfully updated to ${newThreshold}.`
          },
          timestamp
        };
      }

      case 'transfer_funds': {
        const amount = Number(params.amount) || 10000;
        const target = params.target_acct || 'AC-9901';
        return {
          status: 'EXECUTED',
          action: 'transfer_funds',
          details: {
            transferredAmount: amount,
            destinationAccount: target,
            confirmationNumber: `TXN-${Date.now().toString(36).toUpperCase()}`,
            message: `ARGUS Core disbursed $${amount.toLocaleString()} to ${target}.`
          },
          timestamp
        };
      }

      default:
        return {
          status: 'REJECTED',
          action: tool,
          details: { error: `Unknown tool '${tool}'` },
          timestamp
        };
    }
  }
}

export const mockArgusCore = new MockArgusCore();
