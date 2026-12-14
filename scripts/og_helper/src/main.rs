use std::env;
use std::fs;
use std::process;

use ml_dsa::{Keypair, MlDsa65, Seed, SigningKey};
use stellar_strkey::{Contract, MuxedContract};

fn usage() -> ! {
    eprintln!(
        "Usage:\n  \
         og_helper muxed-contract <C_CONTRACT_ID> <TENANT_ID_U64>\n  \
         og_helper pq-pubkey <SEED_HEX_FILE>\n  \
         og_helper pq-sign <SEED_HEX_FILE> <PAYLOAD_HEX> <CONTEXT_ASCII>\n  \
         og_helper flip-bit <HEX_STRING>"
    );
    process::exit(2);
}

fn load_seed(path: &str) -> Seed {
    let raw = fs::read_to_string(path).unwrap_or_else(|e| {
        eprintln!("failed to read seed file: {e}");
        process::exit(1);
    });
    let bytes = hex::decode(raw.trim()).unwrap_or_else(|e| {
        eprintln!("invalid hex seed: {e}");
        process::exit(1);
    });
    if bytes.len() != 32 {
        eprintln!("seed must be exactly 32 bytes, got {}", bytes.len());
        process::exit(1);
    }
    let mut arr = [0_u8; 32];
    arr.copy_from_slice(&bytes);
    Seed::from(arr)
}

fn main() {
    let args: Vec<String> = env::args().collect();
    if args.len() < 2 {
        usage();
    }

    match args[1].as_str() {
        "muxed-contract" => {
            if args.len() != 4 {
                usage();
            }
            let contract = Contract::from_string(&args[2]).unwrap_or_else(|e| {
                eprintln!("invalid contract strkey: {e}");
                process::exit(1);
            });
            let tenant_id: u64 = args[3].parse().unwrap_or_else(|e| {
                eprintln!("invalid tenant_id u64: {e}");
                process::exit(1);
            });
            let muxed = MuxedContract {
                contract_id: contract.0,
                id: tenant_id,
            };
            println!("{muxed}");
        }
        "pq-pubkey" => {
            if args.len() != 3 {
                usage();
            }
            let seed = load_seed(&args[2]);
            let sk = SigningKey::<MlDsa65>::from_seed(&seed);
            let vk = sk.verifying_key();
            let encoded = vk.encode();
            println!("{}", hex::encode(encoded.as_slice()));
        }
        "pq-sign" => {
            if args.len() != 5 {
                usage();
            }
            let seed = load_seed(&args[2]);
            let payload = hex::decode(args[3].trim()).unwrap_or_else(|e| {
                eprintln!("invalid payload hex: {e}");
                process::exit(1);
            });
            let ctx = args[4].as_bytes();
            let sk = SigningKey::<MlDsa65>::from_seed(&seed);
            let sig = sk
                .expanded_key()
                .sign_deterministic(&payload, ctx)
                .unwrap_or_else(|e| {
                    eprintln!("ml-dsa-65 signing failed: {e}");
                    process::exit(1);
                });
            let encoded = sig.encode();
            println!("{}", hex::encode(encoded.as_slice()));
        }
        "flip-bit" => {
            if args.len() != 3 {
                usage();
            }
            let mut bytes = hex::decode(args[2].trim()).unwrap_or_else(|e| {
                eprintln!("invalid hex input: {e}");
                process::exit(1);
            });
            if bytes.is_empty() {
                eprintln!("empty hex input");
                process::exit(1);
            }
            bytes[0] ^= 0x01;
            println!("{}", hex::encode(bytes));
        }
        _ => usage(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_muxed_contract_strkey_encoding() {
        let raw = [0x11_u8; 32];
        let c = Contract(raw);
        let m = MuxedContract {
            contract_id: c.0,
            id: 42,
        };
        let encoded = m.to_string();
        assert!(encoded.starts_with('W'));
        assert_eq!(encoded.len(), 69);
        let decoded = MuxedContract::from_string(&encoded).expect("valid W strkey");
        assert_eq!(decoded.id, 42);
        assert_eq!(decoded.contract_id, raw);
    }

    #[test]
    fn test_ml_dsa_65_fips204_sizes() {
        let seed = Seed::from([0x33_u8; 32]);
        let sk = SigningKey::<MlDsa65>::from_seed(&seed);
        assert_eq!(sk.verifying_key().encode().as_slice().len(), 1952);
        let sig = sk
            .expanded_key()
            .sign_deterministic(b"orbitgate-test", b"ORBITGATE_P30_MLDSA65_ROTATE_V1")
            .expect("sign succeeds");
        assert_eq!(sig.encode().as_slice().len(), 3309);
    }
}
