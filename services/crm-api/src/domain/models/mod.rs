pub mod client;
pub mod client_tag;
pub mod custom_field;

pub use client::{Client, NewClientParams};
pub use client_tag::{ClientTag, TagTone, MAX_CLIENT_TAGS_PER_TENANT, MAX_CLIENT_TAG_NAME_LEN};
pub use custom_field::{
    is_valid_custom_field_key, normalize_options, slugify_custom_field_key, ClientCustomField,
    CustomFieldType, NewCustomFieldParams, MAX_CUSTOM_FIELDS_PER_TENANT, MAX_CUSTOM_FIELD_KEY_LEN,
    MAX_CUSTOM_FIELD_LABEL_LEN, MAX_CUSTOM_FIELD_OPTIONS,
};
