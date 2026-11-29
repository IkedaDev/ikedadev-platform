use identity_api::domain::services::PasswordHasherPort;
use identity_api::infrastructure::Argon2PasswordHasher;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let hasher = Argon2PasswordHasher::new()?;
    for arg in std::env::args().skip(1) {
        let hash = hasher.hash_password(&arg).await?;
        println!("{arg} => {hash}");
    }
    Ok(())
}
