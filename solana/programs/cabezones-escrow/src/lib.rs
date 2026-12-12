use anchor_lang::prelude::*;
use anchor_lang::system_program::{self, Transfer};

// Locally generated program identity. Deployment status: ESTADO-SOLANA.md.
declare_id!("8gbAH18mKiaQwghgDNXDXLKadL3ZiYBbF4ianpftQtn3");

const WAITING: u8 = 0;
const FUNDED: u8 = 1;
const PLAYING: u8 = 2;
const SETTLED: u8 = 3;
const REFUNDED: u8 = 4;

#[program]
pub mod cabezones_escrow {
    use super::*;

    pub fn create_match(ctx: Context<CreateMatch>, match_id: [u8; 32], guest: Pubkey,
        referee: Pubkey, stake: u64, deposit_deadline: i64, settle_deadline: i64) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let host = ctx.accounts.host.key();
        require!(host != guest && referee != host && referee != guest, EscrowError::InvalidPlayers);
        require!(guest != Pubkey::default() && referee != Pubkey::default(), EscrowError::InvalidPlayers);
        require!(stake > 0 && stake.checked_mul(2).is_some(), EscrowError::InvalidStake);
        require!(deposit_deadline > now && deposit_deadline <= now + 300, EscrowError::InvalidDeadline);
        require!(settle_deadline >= deposit_deadline + 180 && settle_deadline <= now + 1800, EscrowError::InvalidDeadline);
        let escrow = &mut ctx.accounts.escrow;
        escrow.set_inner(MatchEscrow {
            match_id, host, guest, referee, stake, deposit_deadline, settle_deadline,
            started_at: 0, state: WAITING, bump: ctx.bumps.escrow, outcome: 2, result_hash: [0; 32],
        });
        system_program::transfer(CpiContext::new(ctx.accounts.system_program.key(), Transfer {
            from: ctx.accounts.host.to_account_info(), to: escrow.to_account_info(),
        }), stake)?;
        Ok(())
    }

    pub fn fund_match(ctx: Context<FundMatch>, stake: u64) -> Result<()> {
        let escrow = &mut ctx.accounts.escrow;
        require!(escrow.state == WAITING, EscrowError::WrongState);
        require!(Clock::get()?.unix_timestamp < escrow.deposit_deadline, EscrowError::Expired);
        require!(stake == escrow.stake, EscrowError::UnequalStake);
        system_program::transfer(CpiContext::new(ctx.accounts.system_program.key(), Transfer {
            from: ctx.accounts.guest.to_account_info(), to: escrow.to_account_info(),
        }), stake)?;
        escrow.state = FUNDED;
        Ok(())
    }

    pub fn start_match(ctx: Context<StartMatch>) -> Result<()> {
        let escrow = &mut ctx.accounts.escrow;
        let now = Clock::get()?.unix_timestamp;
        require!(escrow.state == FUNDED, EscrowError::WrongState);
        require!(now < escrow.settle_deadline - 120, EscrowError::Expired);
        escrow.state = PLAYING;
        escrow.started_at = now;
        Ok(())
    }

    // The designated game server is the trusted result oracle. It cannot send
    // stakes to itself or to any address outside the two fixed participants.
    pub fn settle_match(ctx: Context<SettleMatch>, outcome: u8, result_hash: [u8; 32]) -> Result<()> {
        let escrow = &mut ctx.accounts.escrow;
        require!(escrow.state == PLAYING, EscrowError::WrongState);
        require!(Clock::get()?.unix_timestamp < escrow.settle_deadline, EscrowError::Expired);
        require!(outcome <= 2, EscrowError::InvalidOutcome);
        let stake = escrow.stake;
        escrow.state = if outcome == 2 { REFUNDED } else { SETTLED };
        escrow.outcome = outcome;
        escrow.result_hash = result_hash;
        let source = escrow.to_account_info();
        if outcome == 2 {
            pay(&source, &ctx.accounts.host.to_account_info(), stake)?;
            pay(&source, &ctx.accounts.guest.to_account_info(), stake)?;
        } else {
            let winner = if outcome == 0 { ctx.accounts.host.to_account_info() } else { ctx.accounts.guest.to_account_info() };
            pay(&source, &winner, stake.checked_mul(2).ok_or(EscrowError::InvalidStake)?)?;
        }
        emit!(MatchResolved { match_id: escrow.match_id, outcome, stake, result_hash });
        Ok(())
    }

    pub fn cancel_match(ctx: Context<HostAction>) -> Result<()> {
        let escrow = &mut ctx.accounts.escrow;
        require!(escrow.state == WAITING, EscrowError::WrongState);
        escrow.state = REFUNDED;
        pay(&escrow.to_account_info(), &ctx.accounts.host.to_account_info(), escrow.stake)?;
        Ok(())
    }

    // Anyone can trigger recovery after the deadline, even if the game server
    // has disappeared. The program always refunds the original participants.
    pub fn expire_match(ctx: Context<ExpireMatch>) -> Result<()> {
        let escrow = &mut ctx.accounts.escrow;
        let now = Clock::get()?.unix_timestamp;
        let was_waiting = escrow.state == WAITING;
        require!(was_waiting || escrow.state == FUNDED || escrow.state == PLAYING, EscrowError::WrongState);
        require!(now >= if was_waiting { escrow.deposit_deadline } else { escrow.settle_deadline }, EscrowError::NotExpired);
        escrow.state = REFUNDED;
        let source = escrow.to_account_info();
        pay(&source, &ctx.accounts.host.to_account_info(), escrow.stake)?;
        if !was_waiting { pay(&source, &ctx.accounts.guest.to_account_info(), escrow.stake)?; }
        Ok(())
    }

    pub fn close_receipt(ctx: Context<CloseReceipt>) -> Result<()> {
        require!(ctx.accounts.escrow.state == SETTLED || ctx.accounts.escrow.state == REFUNDED, EscrowError::WrongState);
        Ok(()) // Anchor returns the remaining rent reserve to the host.
    }
}

fn pay(source: &AccountInfo, recipient: &AccountInfo, amount: u64) -> Result<()> {
    let source_balance = source.lamports().checked_sub(amount).ok_or(EscrowError::InvalidStake)?;
    let recipient_balance = recipient.lamports().checked_add(amount).ok_or(EscrowError::InvalidStake)?;
    **source.try_borrow_mut_lamports()? = source_balance;
    **recipient.try_borrow_mut_lamports()? = recipient_balance;
    Ok(())
}

#[derive(Accounts)]
#[instruction(match_id: [u8; 32])]
pub struct CreateMatch<'info> {
    #[account(init, payer = host, space = 8 + MatchEscrow::INIT_SPACE,
        seeds = [b"match", host.key().as_ref(), match_id.as_ref()], bump)]
    pub escrow: Account<'info, MatchEscrow>,
    #[account(mut)]
    pub host: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct FundMatch<'info> {
    #[account(mut, seeds = [b"match", escrow.host.as_ref(), escrow.match_id.as_ref()], bump = escrow.bump, has_one = guest)]
    pub escrow: Account<'info, MatchEscrow>,
    #[account(mut)]
    pub guest: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct StartMatch<'info> {
    #[account(mut, seeds = [b"match", escrow.host.as_ref(), escrow.match_id.as_ref()], bump = escrow.bump, has_one = referee)]
    pub escrow: Account<'info, MatchEscrow>,
    pub referee: Signer<'info>,
}

#[derive(Accounts)]
pub struct SettleMatch<'info> {
    #[account(mut, seeds = [b"match", escrow.host.as_ref(), escrow.match_id.as_ref()], bump = escrow.bump,
        has_one = referee, has_one = host, has_one = guest)]
    pub escrow: Account<'info, MatchEscrow>,
    pub referee: Signer<'info>,
    #[account(mut)]
    pub host: SystemAccount<'info>,
    #[account(mut)]
    pub guest: SystemAccount<'info>,
}

#[derive(Accounts)]
pub struct HostAction<'info> {
    #[account(mut, seeds = [b"match", escrow.host.as_ref(), escrow.match_id.as_ref()], bump = escrow.bump, has_one = host)]
    pub escrow: Account<'info, MatchEscrow>,
    #[account(mut)]
    pub host: Signer<'info>,
}

#[derive(Accounts)]
pub struct ExpireMatch<'info> {
    #[account(mut, seeds = [b"match", escrow.host.as_ref(), escrow.match_id.as_ref()], bump = escrow.bump, has_one = host, has_one = guest)]
    pub escrow: Account<'info, MatchEscrow>,
    #[account(mut)]
    pub host: SystemAccount<'info>,
    #[account(mut)]
    pub guest: SystemAccount<'info>,
}

#[derive(Accounts)]
pub struct CloseReceipt<'info> {
    #[account(mut, close = host, seeds = [b"match", escrow.host.as_ref(), escrow.match_id.as_ref()], bump = escrow.bump, has_one = host)]
    pub escrow: Account<'info, MatchEscrow>,
    #[account(mut)]
    pub host: Signer<'info>,
}

#[account]
#[derive(InitSpace)]
pub struct MatchEscrow {
    pub match_id: [u8; 32],
    pub host: Pubkey,
    pub guest: Pubkey,
    pub referee: Pubkey,
    pub stake: u64,
    pub deposit_deadline: i64,
    pub settle_deadline: i64,
    pub started_at: i64,
    pub state: u8,
    pub bump: u8,
    pub outcome: u8,
    pub result_hash: [u8; 32],
}

#[event]
pub struct MatchResolved { pub match_id: [u8; 32], pub outcome: u8, pub stake: u64, pub result_hash: [u8; 32] }

#[error_code]
pub enum EscrowError {
    #[msg("Los participantes y el árbitro deben ser distintos.")] InvalidPlayers,
    #[msg("Importe inválido.")] InvalidStake,
    #[msg("Los dos jugadores deben aportar exactamente el mismo importe.")] UnequalStake,
    #[msg("Plazos inválidos.")] InvalidDeadline,
    #[msg("La operación no corresponde al estado del depósito.")] WrongState,
    #[msg("El depósito ha caducado.")] Expired,
    #[msg("El plazo de recuperación todavía no ha llegado.")] NotExpired,
    #[msg("Resultado inválido.")] InvalidOutcome,
}
