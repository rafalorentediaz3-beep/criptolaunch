//! Player-owned SOL available for match funding. A delegated debit requires
//! the player's browser key and the referee that the player authorized.

use super::{check, number, pay, recipient, signer, writable};
use pinocchio::{AccountView, Address, ProgramResult, cpi::{Seed, Signer}, error::ProgramError};
use pinocchio_system::{create_account_with_minimum_balance_signed, instructions::Transfer};

const ACCOUNT: [u8; 8] = [93,161,156,214,233,132,140,12];
const DEPOSIT: [u8; 8] = [186,8,114,190,105,180,185,30];
const WITHDRAW: [u8; 8] = [40,143,156,140,220,153,211,217];
const AUTHORIZE: [u8; 8] = [252,202,109,37,151,121,105,185];
const REVOKE: [u8; 8] = [156,69,219,67,123,163,124,236];
const CLOSE: [u8; 8] = [210,105,241,215,255,41,180,97];
pub const CREATE_MATCH: [u8; 8] = [178,97,166,174,102,168,151,163];
pub const FUND_MATCH: [u8; 8] = [146,217,199,26,160,235,66,162];
const MAX_NETWORK_FEE: u64 = 100_000;
// Discriminator, owner, delegate, available lamports, PDA bump and referee.
const SIZE: usize = 113;

pub fn handles(tag: [u8; 8]) -> bool {
    matches!(tag, DEPOSIT | WITHDRAW | AUTHORIZE | REVOKE | CLOSE)
}

pub fn process(program: &Address, accounts: &mut [AccountView], instruction: &[u8], tag: [u8; 8]) -> ProgramResult {
    let (vault, rest) = accounts.split_first_mut().ok_or(ProgramError::NotEnoughAccountKeys)?;
    let (owner, remaining) = rest.split_first_mut().ok_or(ProgramError::NotEnoughAccountKeys)?;
    signer(owner)?;
    recipient(owner, owner.address().as_ref())?;
    writable(vault)?;

    let expected_length = match tag {
        DEPOSIT | WITHDRAW => 16,
        AUTHORIZE => 72,
        REVOKE | CLOSE => 8,
        _ => return Err(ProgramError::InvalidInstructionData),
    };
    check(instruction.len() == expected_length)?;
    if tag == DEPOSIT {
        check(remaining.len() == 1 && remaining[0].address() == &pinocchio_system::ID)?;
    } else {
        check(remaining.is_empty())?;
    }

    if !vault.owned_by(program) {
        check(tag == DEPOSIT && vault.owned_by(&pinocchio_system::ID) && vault.is_data_empty())?;
        let (expected, bump) = Address::find_program_address(&[b"play-vault", owner.address().as_ref()], program);
        check(vault.address() == &expected)?;
        let bump_bytes = [bump];
        let seeds = [Seed::from(b"play-vault".as_slice()), Seed::from(owner.address().as_ref()), Seed::from(bump_bytes.as_slice())];
        create_account_with_minimum_balance_signed(vault, SIZE, program, owner, None, &[Signer::from(&seeds)])?;
        let mut data = vault.try_borrow_mut()?;
        data.fill(0);
        data[..8].copy_from_slice(&ACCOUNT);
        data[8..40].copy_from_slice(owner.address().as_ref());
        data[80] = bump;
    }

    let mut data = read(program, vault, owner.address())?;
    let available = number(&data, 72)?;

    if tag == DEPOSIT {
        let amount = number(instruction, 8)?;
        check(amount > 0)?;
        let new_balance = available.checked_add(amount).ok_or(ProgramError::ArithmeticOverflow)?;
        Transfer { from: owner, to: vault, lamports: amount }.invoke()?;
        data[72..80].copy_from_slice(&new_balance.to_le_bytes());
    } else if tag == WITHDRAW {
        let amount = number(instruction, 8)?;
        check(amount > 0)?;
        let new_balance = available.checked_sub(amount).ok_or(ProgramError::InsufficientFunds)?;
        pay(vault, owner, amount)?;
        data[72..80].copy_from_slice(&new_balance.to_le_bytes());
    } else if tag == AUTHORIZE {
        let delegate = &instruction[8..40];
        let referee = &instruction[40..72];
        check(delegate != [0;32] && delegate != owner.address().as_ref() && delegate != vault.address().as_ref()
            && referee != [0;32] && referee != delegate && referee != owner.address().as_ref())?;
        data[40..72].copy_from_slice(delegate);
        data[81..113].copy_from_slice(referee);
    } else if tag == REVOKE {
        data[40..72].fill(0);
        data[81..113].fill(0);
    } else {
        // Match escrow is independent. Prizes and refunds go to the owner even
        // if the player closes their empty vault while the match is active.
        check(available == 0 && data[40..72] == [0;32])?;
        pay(vault, owner, vault.lamports())?;
        return vault.close();
    }
    vault.try_borrow_mut()?.copy_from_slice(&data);
    Ok(())
}

fn read(program: &Address, vault: &AccountView, owner: &Address) -> Result<[u8; SIZE], ProgramError> {
    writable(vault)?;
    check(vault.owned_by(program) && vault.data_len() == SIZE)?;
    let mut data = [0; SIZE];
    data.copy_from_slice(&vault.try_borrow()?);
    check(data[..8] == ACCOUNT && &data[8..40] == owner.as_ref())?;
    let expected = Address::create_program_address(&[b"play-vault", owner.as_ref(), &[data[80]]], program)?;
    check(vault.address() == &expected)?;
    Ok(data)
}

pub fn sponsor<'a>(accounts: &'a mut [AccountView], owner: &Address, referee_address: &[u8])
    -> Result<(&'a mut AccountView, &'a mut AccountView, &'a AccountView), ProgramError> {
    let [vault, delegate, payer, referee] = accounts else { return Err(ProgramError::NotEnoughAccountKeys); };
    signer(delegate)?;
    signer(payer)?;
    signer(referee)?;
    recipient(payer, payer.address().as_ref())?;
    check(referee.address().as_ref() == referee_address && payer.address() != owner
        && payer.address() != delegate.address() && payer.address() != referee.address()
        && payer.address() != &super::TREASURY)?;
    Ok((vault, payer, delegate))
}

pub fn fund_match(program: &Address, vault: &mut AccountView, escrow: &mut AccountView, payer: &mut AccountView,
    player: &Address, delegate: &Address, referee: &[u8], stake: u64, network_fee: u64, rent: u64) -> ProgramResult {
    let mut data = read(program, vault, player)?;
    check(&data[40..72] == delegate.as_ref() && &data[81..113] == referee && network_fee <= MAX_NETWORK_FEE)?;
    let reimbursement = rent.checked_add(network_fee).ok_or(ProgramError::ArithmeticOverflow)?;
    let available = number(&data, 72)?.checked_sub(stake).and_then(|left| left.checked_sub(reimbursement))
        .ok_or(ProgramError::InsufficientFunds)?;
    pay(vault, escrow, stake.checked_add(rent).ok_or(ProgramError::ArithmeticOverflow)?)?;
    pay(vault, payer, network_fee)?;
    data[72..80].copy_from_slice(&available.to_le_bytes());
    vault.try_borrow_mut()?.copy_from_slice(&data);
    Ok(())
}
