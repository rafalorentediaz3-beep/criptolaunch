#![no_std]

use pinocchio::{AccountView, Address, ProgramResult, cpi::{Seed, Signer},
    error::ProgramError, sysvars::{clock::Clock, Sysvar}};
use pinocchio_system::{create_account_with_minimum_balance_signed, instructions::Transfer};
#[cfg(feature = "vault-preview")]
use pinocchio_system::instructions::{Allocate, Assign};

#[cfg(feature = "vault-preview")]
mod vault;

#[cfg(not(feature = "vault-preview"))]
pinocchio::program_entrypoint!(process_instruction, 5);
#[cfg(feature = "vault-preview")]
pinocchio::program_entrypoint!(process_instruction, 8);
pinocchio::no_allocator!();
pinocchio::nostd_panic_handler!();

// Wire-compatible with the Anchor account and instructions used by the web.
const SIZE: usize = 203;
const ACCOUNT: [u8; 8] = [41,253,245,149,7,243,203,139];
const CREATE: [u8; 8] = [107,2,184,145,70,142,17,165];
const FUND: [u8; 8] = [114,40,57,162,161,146,87,223];
const START: [u8; 8] = [100,246,223,181,176,101,255,19];
const SETTLE: [u8; 8] = [71,124,117,96,191,217,116,24];
const CANCEL: [u8; 8] = [142,136,247,45,92,112,180,83];
const EXPIRE: [u8; 8] = [147,238,215,217,165,172,145,23];
const CLOSE: [u8; 8] = [126,254,244,203,124,164,134,89];
// Operator's public receiving address, confirmed by the owner. Only deposits pay it.
const TREASURY: Address = Address::new_from_array([59,197,103,178,234,181,30,124,207,71,102,158,168,208,91,86,203,20,227,13,249,196,14,62,150,224,132,106,152,211,149,60]);

fn check(ok: bool) -> ProgramResult {
    if ok { Ok(()) } else { Err(ProgramError::InvalidArgument) }
}
fn number(data: &[u8], offset: usize) -> Result<u64, ProgramError> {
    let bytes: [u8; 8] = data.get(offset..offset + 8)
        .ok_or(ProgramError::InvalidInstructionData)?.try_into()
        .map_err(|_| ProgramError::InvalidInstructionData)?;
    Ok(u64::from_le_bytes(bytes))
}
fn signer(account: &AccountView) -> ProgramResult {
    if account.is_signer() { Ok(()) } else { Err(ProgramError::MissingRequiredSignature) }
}
fn writable(account: &AccountView) -> ProgramResult {
    check(account.is_writable() && !account.executable())
}
fn recipient(account: &AccountView, address: &[u8]) -> ProgramResult {
    writable(account)?;
    check(account.address().as_ref() == address && account.owned_by(&pinocchio_system::ID))
}
fn pay(from: &mut AccountView, to: &mut AccountView, amount: u64) -> ProgramResult {
    check(from.address() != to.address())?;
    writable(to)?;
    let debit = from.lamports().checked_sub(amount).ok_or(ProgramError::InsufficientFunds)?;
    let credit = to.lamports().checked_add(amount).ok_or(ProgramError::ArithmeticOverflow)?;
    from.set_lamports(debit);
    to.set_lamports(credit);
    Ok(())
}
fn state(account: &AccountView, program: &Address) -> Result<[u8; SIZE], ProgramError> {
    check(account.owned_by(program) && account.data_len() == SIZE)?;
    writable(account)?;
    let mut data = [0; SIZE];
    data.copy_from_slice(&account.try_borrow()?);
    check(data[..8] == ACCOUNT && data[168] <= 4)?;
    let bump = [data[169]];
    let expected = Address::create_program_address(&[b"match", &data[40..72], &data[8..40], &bump], program)?;
    check(account.address() == &expected)?;
    Ok(data)
}
fn store(account: &mut AccountView, data: &[u8; SIZE]) -> ProgramResult {
    account.try_borrow_mut()?.copy_from_slice(data);
    Ok(())
}

pub fn process_instruction(program: &Address, accounts: &mut [AccountView], instruction: &[u8]) -> ProgramResult {
    let tag: [u8; 8] = instruction.get(..8).ok_or(ProgramError::InvalidInstructionData)?
        .try_into().map_err(|_| ProgramError::InvalidInstructionData)?;
    #[cfg(feature = "vault-preview")]
    if vault::handles(tag) {
        return vault::process(program, accounts, instruction, tag);
    }
    let (escrow, remaining) = accounts.split_first_mut().ok_or(ProgramError::NotEnoughAccountKeys)?;
    writable(escrow)?;
    #[cfg(feature = "vault-preview")]
    let (create_from_balance, fund_from_balance) = (tag == vault::CREATE_MATCH, tag == vault::FUND_MATCH);
    #[cfg(not(feature = "vault-preview"))]
    let (create_from_balance, fund_from_balance) = (false, false);

    if tag == CREATE || create_from_balance {
        check(instruction.len() == if create_from_balance {136} else {128})?;
        check(remaining.len() == if create_from_balance {7} else {3})?;
        let (base, play) = remaining.split_at_mut(3);
        let (funding, treasury) = base.split_at_mut(2);
        let host = &funding[0];
        if !create_from_balance { signer(host)?; }
        recipient(host, host.address().as_ref())?;
        check(funding[1].address() == &pinocchio_system::ID)?;
        recipient(&treasury[0], TREASURY.as_ref())?;
        check(escrow.owned_by(&pinocchio_system::ID) && escrow.is_data_empty())?;
        let guest = &instruction[40..72];
        let referee = &instruction[72..104];
        check(host.address().as_ref() != guest && host.address().as_ref() != referee
            && guest != referee && guest != [0;32] && referee != [0;32])?;
        let stake = number(instruction,104)?;
        check(stake > 0 && stake.checked_mul(2).is_some())?;
        let deposit = number(instruction,112)? as i64;
        let settle = number(instruction,120)? as i64;
        let now = Clock::get()?.unix_timestamp;
        check(deposit > now && deposit <= now.checked_add(300).ok_or(ProgramError::ArithmeticOverflow)?
            && settle >= deposit.checked_add(180).ok_or(ProgramError::ArithmeticOverflow)?
            && settle <= now.checked_add(1800).ok_or(ProgramError::ArithmeticOverflow)?)?;
        let (expected, bump) = Address::find_program_address(&[b"match", host.address().as_ref(), &instruction[8..40]], program);
        check(escrow.address() == &expected && escrow.address() != host.address())?;
        let bump_bytes = [bump];
        let seeds = [Seed::from(b"match".as_slice()), Seed::from(host.address().as_ref()),
            Seed::from(&instruction[8..40]), Seed::from(bump_bytes.as_slice())];
        if !create_from_balance {
            create_account_with_minimum_balance_signed(escrow, SIZE, program, host, None, &[Signer::from(&seeds)])?;
            Transfer {from: host, to: escrow, lamports: stake}.invoke()?;
        }
        #[cfg(feature = "vault-preview")]
        if create_from_balance {
            let (balance, payer, delegate) = vault::sponsor(play, host.address(), referee)?;
            let reserve = pinocchio::sysvars::rent::Rent::get()?.try_minimum_balance(SIZE)?.saturating_sub(escrow.lamports());
            let signers = [Signer::from(&seeds)];
            Allocate { account: escrow, space: SIZE as u64 }.invoke_signed(&signers)?;
            Assign { account: escrow, owner: program }.invoke_signed(&signers)?;
            vault::fund_match(program, balance, escrow, payer, host.address(), delegate.address(), referee,
                stake, number(instruction,128)?, reserve)?;
        }
        pay(escrow, &mut treasury[0], stake / 25)?;
        let mut data = [0; SIZE];
        data[..8].copy_from_slice(&ACCOUNT);
        data[8..40].copy_from_slice(&instruction[8..40]);
        data[40..72].copy_from_slice(host.address().as_ref());
        data[72..104].copy_from_slice(guest);
        data[104..136].copy_from_slice(referee);
        data[136..160].copy_from_slice(&instruction[104..128]);
        data[169] = bump;
        data[170] = 2;
        return store(escrow, &data);
    }

    let mut data = state(escrow, program)?;
    let gross_stake = number(&data,136)?;
    check(gross_stake > 0 && gross_stake.checked_mul(2).is_some())?;
    let commission = gross_stake / 25;
    let stake = gross_stake - commission;
    let phase = data[168];
    if tag == FUND || fund_from_balance {
        check(instruction.len() == if fund_from_balance {24} else {16})?;
        check(remaining.len() == if fund_from_balance {7} else {3})?;
        check(phase == 0)?;
        let (base, play) = remaining.split_at_mut(3);
        let (funding, treasury) = base.split_at_mut(2);
        let guest = &funding[0];
        if !fund_from_balance { signer(guest)?; }
        recipient(guest, &data[72..104])?;
        check(funding[1].address() == &pinocchio_system::ID)?;
        recipient(&treasury[0], TREASURY.as_ref())?;
        check(Clock::get()?.unix_timestamp < number(&data,144)? as i64 && number(instruction,8)? == gross_stake)?;
        if !fund_from_balance { Transfer {from: guest, to: escrow, lamports: gross_stake}.invoke()?; }
        #[cfg(feature = "vault-preview")]
        if fund_from_balance {
            let referee = &data[104..136];
            let (balance, payer, delegate) = vault::sponsor(play, guest.address(), referee)?;
            vault::fund_match(program, balance, escrow, payer, guest.address(), delegate.address(), referee,
                gross_stake, number(instruction,16)?, 0)?;
        }
        pay(escrow, &mut treasury[0], commission)?;
        data[168] = 1;
    } else if tag == START {
        check(instruction.len() == 8 && remaining.len() == 1 && phase == 1)?;
        signer(&remaining[0])?;
        check(remaining[0].address().as_ref() == &data[104..136])?;
        let now = Clock::get()?.unix_timestamp;
        check(now < (number(&data,152)? as i64).checked_sub(120).ok_or(ProgramError::ArithmeticOverflow)?)?;
        data[160..168].copy_from_slice(&now.to_le_bytes());
        data[168] = 2;
    } else if tag == SETTLE {
        check(instruction.len() == 41 && remaining.len() == 3 && phase == 2)?;
        signer(&remaining[0])?;
        check(remaining[0].address().as_ref() == &data[104..136])?;
        check(Clock::get()?.unix_timestamp < number(&data,152)? as i64 && instruction[8] <= 2)?;
        let (_, players) = remaining.split_first_mut().ok_or(ProgramError::NotEnoughAccountKeys)?;
        let (host, guest) = players.split_at_mut(1);
        recipient(&host[0], &data[40..72])?;
        recipient(&guest[0], &data[72..104])?;
        let outcome = instruction[8];
        if outcome == 2 {
            pay(escrow, &mut host[0], stake)?;
            pay(escrow, &mut guest[0], stake)?;
        } else {
            let winner = if outcome == 0 { &mut host[0] } else { &mut guest[0] };
            pay(escrow, winner, stake.checked_mul(2).ok_or(ProgramError::ArithmeticOverflow)?)?;
        }
        data[168] = if outcome == 2 {4} else {3};
        data[170] = outcome;
        data[171..203].copy_from_slice(&instruction[9..41]);
    } else if tag == CANCEL || tag == CLOSE {
        check(instruction.len() == 8 && remaining.len() == 1)?;
        let host = &mut remaining[0];
        signer(host)?;
        recipient(host, &data[40..72])?;
        if tag == CLOSE {
            check(phase == 3 || phase == 4)?;
            pay(escrow, host, escrow.lamports())?;
            return escrow.close();
        }
        check(phase == 0)?;
        pay(escrow, host, stake)?;
        data[168] = 4;
    } else if tag == EXPIRE {
        check(instruction.len() == 8 && remaining.len() == 2 && phase <= 2)?;
        let (host, guest) = remaining.split_at_mut(1);
        recipient(&host[0], &data[40..72])?;
        recipient(&guest[0], &data[72..104])?;
        let deadline = number(&data,if phase == 0 {144} else {152})? as i64;
        check(Clock::get()?.unix_timestamp >= deadline)?;
        pay(escrow, &mut host[0], stake)?;
        if phase != 0 {pay(escrow, &mut guest[0], stake)?;}
        data[168] = 4;
    } else {
        return Err(ProgramError::InvalidInstructionData);
    }
    store(escrow, &data)
}
