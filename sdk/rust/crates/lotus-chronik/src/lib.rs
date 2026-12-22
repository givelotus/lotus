//! Async binary Protobuf HTTP client for the unified bare-root Lotus Chronik API.
//!
//! Covers:
//! - Lotus confirmed index: `GET /status`, `POST /branches/utxos`,
//!   `POST /branches/outputs`, `GET /outputs/:txid/:out_idx`
//! - Lotus confirmed explorer: `GET /explorer/blocks*`,
//!   `GET /explorer/transactions*`, `GET /explorer/assets*`
//! - Core Chronik: `GET /blockchain-info`, `GET /tx/:txid`, `POST /broadcast-tx`,
//!   native branch and asset history and UTXOs
//!
//! All requests negotiate binary Protobuf (`application/x-protobuf`) using
//! generated `prost` bindings from `chronik.proto` and `lotus_index.proto`.
//! For an application-owned WebSocket subscription, [`decode_ws_tx_status`]
//! reads transaction status updates from incoming binary messages.

use lotus_core::block::{BlockHeader, MAX_BLOCK_TRANSACTIONS};
use lotus_core::fees::FeeRates;
use lotus_core::hash::{Hash32, NodeHashTextOrder, NODE_HASH_TEXT_ORDER};
use lotus_core::tx::MAX_MONEY_ATOMS;
use prost::Message;
use reqwest::header::{ACCEPT, CONTENT_TYPE};
use reqwest::{Client, StatusCode};
use thiserror::Error;

/// Generated `prost` bindings for `chronik.proto` and `lotus_index.proto` (package `chronik`).
#[allow(clippy::all)]
pub mod proto {
    include!(concat!(env!("OUT_DIR"), "/chronik.rs"));
}

pub use proto::{
    BlockchainInfo, BranchMatch, BranchPositionClause, BranchQueryRequest, BranchQueryResponse,
    BroadcastTxRequest, BroadcastTxResponse, LotusAnchor, LotusAssetEvent,
    LotusAssetEventsResponse, LotusAssetMetadata, LotusAssetOutputsResponse, LotusAssetResponse,
    LotusAssetSummary, LotusAssetSupply, LotusAssetsResponse, LotusBinding, LotusBlockDetail,
    LotusBlockHeader, LotusBlockResponse, LotusBlockSummary, LotusBlockTxLocation,
    LotusBlockTxsResponse, LotusBlocksResponse, LotusBranchPath, LotusCapabilities,
    LotusCoinbaseData, LotusCoverage, LotusError, LotusLimits, LotusOutputRecord,
    LotusOutputResponse, LotusResolvedCoin, LotusSnapshot, LotusSpendInfo, LotusStatusResponse,
    LotusTxDetail, LotusTxInputRecord, LotusTxInputsResponse, LotusTxLocation,
    LotusTxOutputsResponse, LotusTxResponse, LotusTxSummary, LotusTxWireResponse,
    LotusTxWitnessesResponse, LotusUnconfirmedSpend, LotusWireRange, LotusWitnessRecord,
    LotusWitnessTableRef, TxStatus,
};

const PROTOBUF_MIME: &str = "application/x-protobuf";
const MAX_WIRE_CHUNK_BYTES: u64 = 32_768;

/// A status update for a watched transaction, keyed by its digest bytes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TxStatusUpdate {
    pub txid: Hash32,
    pub status: TxStatus,
}

/// Decode a transaction status update from a binary `/ws` message.
///
/// Returns `None` for other events, including types a newer Chronik may add.
/// After a reconnect, use [`ChronikClient::core_tx_by_digest`] to reload each
/// watched transaction. Events sent while disconnected may have been missed.
pub fn decode_ws_tx_status(frame: &[u8]) -> Result<Option<TxStatusUpdate>, ChronikError> {
    let Some(proto::ws_msg::MsgType::Tx(tx)) = proto::WsMsg::decode(frame)?.msg_type else {
        return Ok(None);
    };
    let status = match proto::TxMsgType::try_from(tx.msg_type) {
        Ok(proto::TxMsgType::TxAddedToMempool) => TxStatus::Unconfirmed,
        Ok(proto::TxMsgType::TxConfirmed) => TxStatus::Confirmed,
        Ok(proto::TxMsgType::TxStatusChanged) => match TxStatus::try_from(tx.tx_status) {
            Ok(status @ (TxStatus::Unconfirmed | TxStatus::Frozen)) => status,
            _ => return Ok(None),
        },
        _ => return Ok(None),
    };
    let Ok(txid) = tx.txid.as_slice().try_into() else {
        return Ok(None);
    };
    Ok(Some(TxStatusUpdate { txid, status }))
}

/// Relay pricing for a transaction entering the next block.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FeeQuote {
    pub tip_height: u64,
    pub tip_block_id: Hash32,
    pub rates: FeeRates,
}

impl LotusStatusResponse {
    /// Read the complete fee quote for the authoritative tip in this response.
    /// An absent rate, absent dust limit or mismatched tip means the quote is unavailable.
    pub fn fee_quote(&self) -> Option<FeeQuote> {
        let rate = self.fee_rate.as_ref()?;
        let dust_limit_atoms = self.dust_limit_atoms?;
        let tip = self.authoritative_anchor.as_ref()?;
        let tip_block_id: Hash32 = tip.block_id.as_slice().try_into().ok()?;
        if rate.height != tip.height
            || rate.block_id != tip_block_id
            || rate.floor_atoms_per_kcu == 0
            || rate.floor_atoms_per_kcu > rate.atoms_per_kcu
            || dust_limit_atoms == 0
        {
            return None;
        }
        Some(FeeQuote {
            tip_height: tip.height,
            tip_block_id,
            rates: FeeRates {
                relay_atoms_per_kcu: rate.atoms_per_kcu,
                floor_atoms_per_kcu: rate.floor_atoms_per_kcu,
                dust_limit_atoms,
            },
        })
    }

    /// Read a fee quote after checking the chain, genesis and header profile against a trusted binding.
    pub fn fee_quote_for(&self, expected: &LotusBinding) -> Option<FeeQuote> {
        if expected.chain_id.len() != 32
            || expected.genesis.len() != 32
            || expected.profile_id.len() != 32
            || self.binding.as_ref() != Some(expected)
        {
            return None;
        }
        self.fee_quote()
    }
}

/// Typed errors returned by [`ChronikClient`].
#[derive(Debug, Error)]
pub enum ChronikError {
    /// HTTP 409: pinned `snapshot_token` or cursor was invalidated by a tip change.
    #[error("stale snapshot (409): {message}")]
    StaleSnapshot {
        code: Option<String>,
        message: String,
    },
    /// HTTP 404: requested block, transaction, asset, or output was not found.
    #[error("not found (404): {message}")]
    NotFound {
        code: Option<String>,
        message: String,
    },
    /// HTTP 503: indexer unavailable or reorg in flight.
    #[error("service unavailable (503): {message}")]
    Unavailable {
        code: Option<String>,
        message: String,
    },
    /// Any other non-success HTTP status code.
    #[error("unexpected HTTP status {status}: {message}")]
    HttpStatus {
        status: u16,
        code: Option<String>,
        message: String,
    },
    /// Underlying HTTP transport error.
    #[error("transport error: {0}")]
    Transport(#[from] reqwest::Error),
    /// Protobuf decoding error.
    #[error("protobuf decode error: {0}")]
    Decode(#[from] prost::DecodeError),
    /// The decoded block is missing the requested height or a complete hash.
    #[error("block response must identify requested height {height} with a 32-byte hash")]
    InvalidBlockResponse { height: u64 },
    /// The native block detail does not match the selector or its supplied header.
    #[error("block detail does not match the request or its header")]
    InvalidBlockDetailResponse,
    /// A native block summary exceeds the consensus transaction count limit.
    #[error("Lotus block transaction count {count} exceeds the consensus limit")]
    InvalidBlockTransactionCount { count: u32 },
    /// A transaction in the decoded page does not identify the requested block.
    #[error("block transaction page contains an item without the requested block ID")]
    InvalidBlockTransactionsResponse,
    /// The decoded transaction does not identify the requested digest.
    #[error("transaction response does not identify the requested ID")]
    InvalidTransactionResponse,
    /// The returned wire chunk does not identify the requested transaction, snapshot, or range.
    #[error(
        "transaction wire response does not match the requested transaction, snapshot, or range"
    )]
    InvalidTransactionWireResponse,
    /// A decoded output has an invalid amount or does not identify the requested outpoint.
    #[error("invalid output record in Chronik response")]
    InvalidOutputResponse,
    /// A batch response omitted, reordered, or substituted a requested script.
    #[error("script batch response does not match the requested scripts")]
    InvalidScriptBatchResponse,
}

/// A native group keyed by its 32 raw digest bytes.
///
/// URL routes format the payload with the client's [`NodeHashTextOrder`];
/// binary Protobuf batch requests always send the raw digest bytes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NativeScript {
    Branch(Hash32),
    /// Compatibility alias for the same native branch root.
    Taproot(Hash32),
    Asset(Hash32),
}

impl NativeScript {
    fn parts(&self) -> (&'static str, &Hash32) {
        match self {
            Self::Branch(root) => ("branch", root),
            Self::Taproot(root) => ("taproot", root),
            Self::Asset(id) => ("asset", id),
        }
    }

    fn path(&self, order: NodeHashTextOrder, endpoint: &str) -> String {
        let (kind, payload) = self.parts();
        format!("/script/{kind}/{}/{endpoint}", order.format(payload))
    }

    fn reference(&self) -> proto::ScriptRef {
        let (kind, payload) = self.parts();
        proto::ScriptRef {
            script_type: kind.into(),
            payload: payload.to_vec(),
        }
    }
}

/// History selection for a native script group.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ScriptHistory {
    /// Combined history in the server's page order.
    All,
    /// Confirmed history in the server's page order.
    Confirmed,
    /// All current unconfirmed transactions for the group.
    Unconfirmed,
}

/// Optional pagination and snapshot pinning parameters for list routes.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct QueryOptions<'a> {
    pub snapshot_token: Option<&'a str>,
    pub page_size: Option<u32>,
    pub cursor: Option<&'a str>,
}

/// Async binary Protobuf client for the unified bare-root Lotus Chronik API.
#[derive(Debug, Clone)]
pub struct ChronikClient {
    base_url: String,
    http: Client,
    core_hash_text_order: NodeHashTextOrder,
}

impl ChronikClient {
    /// Create a new client targeting a Chronik root `base_url`
    /// (e.g. `http://127.0.0.1:19444` or `https://node.example/chronik`).
    /// Trailing slashes are stripped automatically.
    pub fn new(base_url: impl Into<String>) -> Self {
        Self::with_client(base_url, Client::new())
    }

    /// Create a new client using a caller-supplied [`reqwest::Client`].
    pub fn with_client(base_url: impl Into<String>, http: Client) -> Self {
        let base_url = base_url.into().trim_end_matches('/').to_string();
        Self {
            base_url,
            http,
            core_hash_text_order: NODE_HASH_TEXT_ORDER,
        }
    }

    /// Set the standalone hash text order used for Chronik URL selectors on this endpoint.
    ///
    /// [`NodeHashTextOrder::Reversed`] (`"reverse-native"`) is the default for current Lotus nodes.
    /// Use [`NodeHashTextOrder::Digest`] for `preview.7` / `"native"` nodes.
    /// Applies to all core (`/tx`, `/raw-tx`, `/script/*`) and native/explorer
    /// (`/outputs/*`, `/explorer/*`) text URL routes; binary Protobuf `bytes` payloads stay raw.
    pub fn with_core_hash_text_order(mut self, order: NodeHashTextOrder) -> Self {
        self.core_hash_text_order = order;
        self
    }

    /// Alias for [`Self::with_core_hash_text_order`].
    pub fn with_hash_text_order(self, order: NodeHashTextOrder) -> Self {
        self.with_core_hash_text_order(order)
    }

    /// Return the standalone hash text order configured for this endpoint.
    pub fn hash_text_order(&self) -> NodeHashTextOrder {
        self.core_hash_text_order
    }

    /// Return the normalized base URL (without trailing slash).
    pub fn base_url(&self) -> &str {
        &self.base_url
    }

    // ---- Core Chronik routes ----

    /// `GET /blockchain-info`
    pub async fn blockchain_info(&self) -> Result<BlockchainInfo, ChronikError> {
        self.get_proto("/blockchain-info", &[]).await
    }

    /// `GET /block/:height` with the requested height and a 32-byte digest checked.
    /// Aggregate amounts remain exact decimal strings in `block_info`.
    pub async fn core_block_by_height(&self, height: u64) -> Result<proto::Block, ChronikError> {
        let block: proto::Block = self.get_proto(&format!("/block/{height}"), &[]).await?;
        if !block.block_info.as_ref().is_some_and(|info| {
            u64::try_from(info.height).ok() == Some(height) && info.hash.len() == 32
        }) {
            return Err(ChronikError::InvalidBlockResponse { height });
        }
        Ok(block)
    }

    /// `GET /tx/:txid` with the caller supplying the route's hexadecimal text.
    /// The decoded transaction ID must match that selector.
    pub async fn core_tx(&self, txid_rpc_hex: &str) -> Result<proto::Tx, ChronikError> {
        let tx: proto::Tx = self.get_proto(&format!("/tx/{txid_rpc_hex}"), &[]).await?;
        if !self.matches_hash_text(txid_rpc_hex, &tx.txid) {
            return Err(ChronikError::InvalidTransactionResponse);
        }
        Ok(tx)
    }

    /// `GET /tx/:txid` with a transaction ID in digest order.
    pub async fn core_tx_by_digest(&self, txid: &Hash32) -> Result<proto::Tx, ChronikError> {
        self.core_tx(&self.core_hash_text_order.format(txid)).await
    }

    /// `GET /raw-tx/:txid` with a transaction ID in digest order.
    pub async fn core_raw_tx_by_digest(&self, txid: &Hash32) -> Result<proto::RawTx, ChronikError> {
        self.get_proto(
            &format!("/raw-tx/{}", self.core_hash_text_order.format(txid)),
            &[],
        )
        .await
    }

    /// `GET /script/:type/:payload/{history,confirmed-txs,unconfirmed-txs}`.
    /// The unconfirmed route returns the full mempool view and ignores pagination.
    pub async fn native_script_history(
        &self,
        script: NativeScript,
        history: ScriptHistory,
        page: Option<u32>,
        page_size: Option<u32>,
    ) -> Result<proto::TxHistoryPage, ChronikError> {
        let mut params = Vec::new();
        let endpoint = match history {
            ScriptHistory::All => "history",
            ScriptHistory::Confirmed => "confirmed-txs",
            ScriptHistory::Unconfirmed => "unconfirmed-txs",
        };
        if history != ScriptHistory::Unconfirmed {
            if let Some(page) = page {
                params.push(("page", page.to_string()));
            }
            if let Some(size) = page_size {
                params.push(("page_size", size.to_string()));
            }
        }
        self.get_proto(&script.path(self.core_hash_text_order, endpoint), &params)
            .await
    }

    /// `GET /script/:type/:payload/utxos`. Native coin value is in `sats`.
    /// Lotus token coins have zero native value and a separate `token` quantity.
    pub async fn native_script_utxos(
        &self,
        script: NativeScript,
    ) -> Result<proto::ScriptUtxos, ChronikError> {
        self.get_proto(&script.path(self.core_hash_text_order, "utxos"), &[])
            .await
    }

    /// `POST /script/batch/utxos` for native script groups in request order.
    pub async fn native_script_batch_utxos(
        &self,
        scripts: &[NativeScript],
    ) -> Result<proto::ScriptBatchUtxosResponse, ChronikError> {
        let req = proto::ScriptBatchUtxosRequest {
            params: Some(proto::ScriptBatchUtxosParams {
                scripts: scripts.iter().map(NativeScript::reference).collect(),
            }),
        };
        let response: proto::ScriptBatchUtxosResponse =
            self.post_proto("/script/batch/utxos", &req, &[]).await?;
        check_script_batch(scripts, response.rows.iter().map(|row| row.script.as_ref()))?;
        Ok(response)
    }

    /// `POST /script/batch/summary` for native script groups in request order.
    pub async fn native_script_batch_summary(
        &self,
        scripts: &[NativeScript],
    ) -> Result<proto::ScriptBatchSummaryResponse, ChronikError> {
        let req = proto::ScriptBatchSummaryRequest {
            params: Some(proto::ScriptBatchSummaryParams {
                scripts: scripts.iter().map(NativeScript::reference).collect(),
            }),
        };
        let response: proto::ScriptBatchSummaryResponse =
            self.post_proto("/script/batch/summary", &req, &[]).await?;
        check_script_batch(scripts, response.rows.iter().map(|row| row.script.as_ref()))?;
        Ok(response)
    }

    /// `POST /broadcast-tx`
    pub async fn broadcast_tx(&self, raw_tx: Vec<u8>) -> Result<BroadcastTxResponse, ChronikError> {
        let req = BroadcastTxRequest {
            raw_tx,
            ..Default::default()
        };
        self.post_proto("/broadcast-tx", &req, &[]).await
    }

    // ---- Lotus confirmed-index routes (bare root) ----

    /// `GET /status`
    pub async fn status(&self) -> Result<LotusStatusResponse, ChronikError> {
        self.get_proto("/status", &[]).await
    }

    /// `POST /branches/utxos` with optional `snapshot_token` query parameter.
    /// Check `unconfirmed_spend` before using a returned coin as an input.
    pub async fn branch_utxos(
        &self,
        request: &BranchQueryRequest,
        snapshot_token: Option<&str>,
    ) -> Result<BranchQueryResponse, ChronikError> {
        self.branch_query("/branches/utxos", request, snapshot_token)
            .await
    }

    /// `POST /branches/outputs` with optional `snapshot_token` query parameter.
    /// The first page carries the separate `unconfirmed_items` list. The
    /// snapshot token and cursor cover confirmed `items` only.
    pub async fn branch_outputs(
        &self,
        request: &BranchQueryRequest,
        snapshot_token: Option<&str>,
    ) -> Result<BranchQueryResponse, ChronikError> {
        self.branch_query("/branches/outputs", request, snapshot_token)
            .await
    }

    async fn branch_query(
        &self,
        path: &str,
        request: &BranchQueryRequest,
        snapshot_token: Option<&str>,
    ) -> Result<BranchQueryResponse, ChronikError> {
        let params = snapshot_params(snapshot_token);
        let response: BranchQueryResponse = self.post_proto(path, request, &params).await?;
        validate_output_amounts(
            response
                .items
                .iter()
                .chain(&response.unconfirmed_items)
                .filter_map(|item| item.record.as_ref()),
        )?;
        Ok(response)
    }

    /// `GET /outputs/:txid/:out_idx` with the returned outpoint and amount checked.
    pub async fn output_by_outpoint(
        &self,
        txid: &str,
        out_idx: u32,
        snapshot_token: Option<&str>,
    ) -> Result<LotusOutputResponse, ChronikError> {
        let params = snapshot_params(snapshot_token);
        let response: LotusOutputResponse = self
            .get_proto(&format!("/outputs/{txid}/{out_idx}"), &params)
            .await?;
        if !response.output.as_ref().is_some_and(|output| {
            output.out_idx == out_idx && self.matches_hash_text(txid, &output.txid)
        }) {
            return Err(ChronikError::InvalidOutputResponse);
        }
        validate_output_amounts(&response.output)?;
        Ok(response)
    }

    /// `GET /outputs/:txid/:out_idx` with a transaction ID in digest order.
    pub async fn output_by_outpoint_digest(
        &self,
        txid: &Hash32,
        out_idx: u32,
        snapshot_token: Option<&str>,
    ) -> Result<LotusOutputResponse, ChronikError> {
        self.output_by_outpoint(
            &self.core_hash_text_order.format(txid),
            out_idx,
            snapshot_token,
        )
        .await
    }

    // ---- Lotus confirmed explorer routes (/explorer/*) ----

    /// `GET /explorer/blocks`
    pub async fn blocks(
        &self,
        opts: QueryOptions<'_>,
    ) -> Result<LotusBlocksResponse, ChronikError> {
        let params = query_params(opts);
        let response: LotusBlocksResponse = self.get_proto("/explorer/blocks", &params).await?;
        for summary in &response.items {
            check_block_transaction_count(summary.tx_count)?;
        }
        Ok(response)
    }

    /// `GET /explorer/blocks/by-height/:height` with the height and complete block ID checked.
    pub async fn block_by_height(
        &self,
        height: u64,
        snapshot_token: Option<&str>,
    ) -> Result<LotusBlockResponse, ChronikError> {
        self.block_detail(
            &format!("/explorer/blocks/by-height/{height}"),
            snapshot_token,
            |summary| summary.height == height && summary.block_id.len() == 32,
        )
        .await
    }

    /// `GET /explorer/blocks/:block_id` with the returned block ID checked.
    pub async fn block_by_id(
        &self,
        block_id: &str,
        snapshot_token: Option<&str>,
    ) -> Result<LotusBlockResponse, ChronikError> {
        self.block_detail(
            &format!("/explorer/blocks/{block_id}"),
            snapshot_token,
            |summary| self.matches_hash_text(block_id, &summary.block_id),
        )
        .await
    }

    /// `GET /explorer/blocks/:block_id` with a block ID in digest order.
    pub async fn block_by_digest(
        &self,
        block_id: &Hash32,
        snapshot_token: Option<&str>,
    ) -> Result<LotusBlockResponse, ChronikError> {
        self.block_by_id(&self.core_hash_text_order.format(block_id), snapshot_token)
            .await
    }

    async fn block_detail(
        &self,
        path: &str,
        snapshot_token: Option<&str>,
        matches_summary: impl FnOnce(&LotusBlockSummary) -> bool,
    ) -> Result<LotusBlockResponse, ChronikError> {
        let params = snapshot_params(snapshot_token);
        let response: LotusBlockResponse = self.get_proto(path, &params).await?;
        let block = response
            .block
            .as_ref()
            .ok_or(ChronikError::InvalidBlockDetailResponse)?;
        let summary = block
            .summary
            .as_ref()
            .ok_or(ChronikError::InvalidBlockDetailResponse)?;
        if !matches_summary(summary) || !block_header_matches(block, summary) {
            return Err(ChronikError::InvalidBlockDetailResponse);
        }
        check_block_transaction_count(summary.tx_count)?;
        Ok(response)
    }

    /// `GET /explorer/blocks/:block_id/transactions` with each item's block ID checked.
    ///
    /// An empty page has no block ID in its envelope.
    pub async fn block_transactions(
        &self,
        block_id: &str,
        opts: QueryOptions<'_>,
    ) -> Result<LotusBlockTxsResponse, ChronikError> {
        let params = query_params(opts);
        let response: LotusBlockTxsResponse = self
            .get_proto(
                &format!("/explorer/blocks/{block_id}/transactions"),
                &params,
            )
            .await?;
        if response.items.iter().any(|item| {
            !item
                .location
                .as_ref()
                .is_some_and(|location| self.matches_hash_text(block_id, &location.block_id))
        }) {
            return Err(ChronikError::InvalidBlockTransactionsResponse);
        }
        Ok(response)
    }

    /// `GET /explorer/blocks/:block_id/transactions` with a block ID in digest order.
    pub async fn block_transactions_by_digest(
        &self,
        block_id: &Hash32,
        opts: QueryOptions<'_>,
    ) -> Result<LotusBlockTxsResponse, ChronikError> {
        self.block_transactions(&self.core_hash_text_order.format(block_id), opts)
            .await
    }

    /// `GET /explorer/transactions/by-id/:txid` with the returned ID checked.
    pub async fn transaction_by_id(
        &self,
        txid: &str,
        snapshot_token: Option<&str>,
    ) -> Result<LotusTxResponse, ChronikError> {
        self.transaction_detail("by-id", txid, snapshot_token, |summary| &summary.txid)
            .await
    }

    /// `GET /explorer/transactions/by-id/:txid` with a transaction ID in digest order.
    pub async fn transaction_by_id_digest(
        &self,
        txid: &Hash32,
        snapshot_token: Option<&str>,
    ) -> Result<LotusTxResponse, ChronikError> {
        self.transaction_by_id(&self.core_hash_text_order.format(txid), snapshot_token)
            .await
    }

    /// `GET /explorer/transactions/by-hash/:txhash` with the returned hash checked.
    pub async fn transaction_by_hash(
        &self,
        txhash: &str,
        snapshot_token: Option<&str>,
    ) -> Result<LotusTxResponse, ChronikError> {
        self.transaction_detail("by-hash", txhash, snapshot_token, |summary| &summary.txhash)
            .await
    }

    /// `GET /explorer/transactions/by-hash/:txhash` with a transaction hash in digest order.
    pub async fn transaction_by_hash_digest(
        &self,
        txhash: &Hash32,
        snapshot_token: Option<&str>,
    ) -> Result<LotusTxResponse, ChronikError> {
        self.transaction_by_hash(&self.core_hash_text_order.format(txhash), snapshot_token)
            .await
    }

    async fn transaction_detail(
        &self,
        lookup: &str,
        selector: &str,
        snapshot_token: Option<&str>,
        digest: fn(&LotusTxSummary) -> &[u8],
    ) -> Result<LotusTxResponse, ChronikError> {
        let params = snapshot_params(snapshot_token);
        let response: LotusTxResponse = self
            .get_proto(
                &format!("/explorer/transactions/{lookup}/{selector}"),
                &params,
            )
            .await?;
        let summary = response.tx.as_ref().and_then(|tx| tx.summary.as_ref());
        if !summary.is_some_and(|summary| self.matches_hash_text(selector, digest(summary))) {
            return Err(ChronikError::InvalidTransactionResponse);
        }
        Ok(response)
    }

    /// `GET /explorer/transactions/by-id/:txid/inputs`
    pub async fn transaction_inputs(
        &self,
        txid: &str,
        opts: QueryOptions<'_>,
    ) -> Result<LotusTxInputsResponse, ChronikError> {
        let params = query_params(opts);
        let response: LotusTxInputsResponse = self
            .get_proto(
                &format!("/explorer/transactions/by-id/{txid}/inputs"),
                &params,
            )
            .await?;
        validate_output_amounts(response.items.iter().filter_map(|item| {
            item.resolved_coin
                .as_ref()
                .and_then(|coin| coin.output.as_ref())
        }))?;
        Ok(response)
    }

    /// `GET /explorer/transactions/by-id/:txid/inputs` with a transaction ID in digest order.
    pub async fn transaction_inputs_by_digest(
        &self,
        txid: &Hash32,
        opts: QueryOptions<'_>,
    ) -> Result<LotusTxInputsResponse, ChronikError> {
        self.transaction_inputs(&self.core_hash_text_order.format(txid), opts)
            .await
    }

    /// `GET /explorer/transactions/by-id/:txid/outputs`
    pub async fn transaction_outputs(
        &self,
        txid: &str,
        opts: QueryOptions<'_>,
    ) -> Result<LotusTxOutputsResponse, ChronikError> {
        let params = query_params(opts);
        let response: LotusTxOutputsResponse = self
            .get_proto(
                &format!("/explorer/transactions/by-id/{txid}/outputs"),
                &params,
            )
            .await?;
        validate_output_amounts(&response.items)?;
        Ok(response)
    }

    /// `GET /explorer/transactions/by-id/:txid/outputs` with a transaction ID in digest order.
    pub async fn transaction_outputs_by_digest(
        &self,
        txid: &Hash32,
        opts: QueryOptions<'_>,
    ) -> Result<LotusTxOutputsResponse, ChronikError> {
        self.transaction_outputs(&self.core_hash_text_order.format(txid), opts)
            .await
    }

    /// `GET /explorer/transactions/by-id/:txid/witnesses`
    pub async fn transaction_witnesses(
        &self,
        txid: &str,
        opts: QueryOptions<'_>,
    ) -> Result<LotusTxWitnessesResponse, ChronikError> {
        let params = query_params(opts);
        self.get_proto(
            &format!("/explorer/transactions/by-id/{txid}/witnesses"),
            &params,
        )
        .await
    }

    /// `GET /explorer/transactions/by-id/:txid/witnesses` with a transaction ID in digest order.
    pub async fn transaction_witnesses_by_digest(
        &self,
        txid: &Hash32,
        opts: QueryOptions<'_>,
    ) -> Result<LotusTxWitnessesResponse, ChronikError> {
        self.transaction_witnesses(&self.core_hash_text_order.format(txid), opts)
            .await
    }

    /// `GET /explorer/transactions/by-id/:txid/wire` with the returned ID and range checked.
    pub async fn transaction_wire(
        &self,
        txid: &str,
        offset: Option<u64>,
        length: Option<u64>,
        snapshot_token: Option<&str>,
    ) -> Result<LotusTxWireResponse, ChronikError> {
        let mut params = snapshot_params(snapshot_token);
        if let Some(off) = offset {
            params.push(("offset", off.to_string()));
        }
        if let Some(len) = length {
            params.push(("length", len.to_string()));
        }
        let response: LotusTxWireResponse = self
            .get_proto(
                &format!("/explorer/transactions/by-id/{txid}/wire"),
                &params,
            )
            .await?;

        let start = offset.unwrap_or(0);
        let length = length.unwrap_or(MAX_WIRE_CHUNK_BYTES);
        if !(1..=MAX_WIRE_CHUNK_BYTES).contains(&length) {
            return Err(ChronikError::InvalidTransactionWireResponse);
        }
        let end = start
            .checked_add(length)
            .ok_or(ChronikError::InvalidTransactionWireResponse)?
            .min(response.total_bytes);
        let expected_bytes = end
            .checked_sub(start)
            .ok_or(ChronikError::InvalidTransactionWireResponse)?;
        let expected_next = (end < response.total_bytes).then_some(end);
        let matches_snapshot = match snapshot_token {
            Some(token) => !token.is_empty() && response.snapshot_token == token,
            None => start == 0,
        };
        if !self.matches_hash_text(txid, &response.txid)
            || response.txhash.len() != 32
            || response.total_bytes == 0
            || !matches_snapshot
            || response.offset != start
            || response.wire_bytes.len() as u64 != expected_bytes
            || response.next_offset != expected_next
        {
            return Err(ChronikError::InvalidTransactionWireResponse);
        }
        Ok(response)
    }

    /// `GET /explorer/transactions/by-id/:txid/wire` with a transaction ID in digest order.
    pub async fn transaction_wire_by_digest(
        &self,
        txid: &Hash32,
        offset: Option<u64>,
        length: Option<u64>,
        snapshot_token: Option<&str>,
    ) -> Result<LotusTxWireResponse, ChronikError> {
        self.transaction_wire(
            &self.core_hash_text_order.format(txid),
            offset,
            length,
            snapshot_token,
        )
        .await
    }

    /// `GET /explorer/assets`
    pub async fn assets(
        &self,
        opts: QueryOptions<'_>,
    ) -> Result<LotusAssetsResponse, ChronikError> {
        let params = query_params(opts);
        self.get_proto("/explorer/assets", &params).await
    }

    /// `GET /explorer/assets/:token_id`
    pub async fn asset_by_id(
        &self,
        token_id: &str,
        snapshot_token: Option<&str>,
    ) -> Result<LotusAssetResponse, ChronikError> {
        let params = snapshot_params(snapshot_token);
        self.get_proto(&format!("/explorer/assets/{token_id}"), &params)
            .await
    }

    /// `GET /explorer/assets/:token_id` with a token ID in digest order.
    pub async fn asset_by_digest(
        &self,
        token_id: &Hash32,
        snapshot_token: Option<&str>,
    ) -> Result<LotusAssetResponse, ChronikError> {
        self.asset_by_id(&self.core_hash_text_order.format(token_id), snapshot_token)
            .await
    }

    /// `GET /explorer/assets/:token_id/events`
    pub async fn asset_events(
        &self,
        token_id: &str,
        opts: QueryOptions<'_>,
    ) -> Result<LotusAssetEventsResponse, ChronikError> {
        let params = query_params(opts);
        self.get_proto(&format!("/explorer/assets/{token_id}/events"), &params)
            .await
    }

    /// `GET /explorer/assets/:token_id/events` with a token ID in digest order.
    pub async fn asset_events_by_digest(
        &self,
        token_id: &Hash32,
        opts: QueryOptions<'_>,
    ) -> Result<LotusAssetEventsResponse, ChronikError> {
        self.asset_events(&self.core_hash_text_order.format(token_id), opts)
            .await
    }

    /// `GET /explorer/assets/:token_id/outputs`
    pub async fn asset_outputs(
        &self,
        token_id: &str,
        opts: QueryOptions<'_>,
    ) -> Result<LotusAssetOutputsResponse, ChronikError> {
        let params = query_params(opts);
        let response: LotusAssetOutputsResponse = self
            .get_proto(&format!("/explorer/assets/{token_id}/outputs"), &params)
            .await?;
        validate_output_amounts(&response.items)?;
        Ok(response)
    }

    /// `GET /explorer/assets/:token_id/outputs` with a token ID in digest order.
    pub async fn asset_outputs_by_digest(
        &self,
        token_id: &Hash32,
        opts: QueryOptions<'_>,
    ) -> Result<LotusAssetOutputsResponse, ChronikError> {
        self.asset_outputs(&self.core_hash_text_order.format(token_id), opts)
            .await
    }

    fn matches_hash_text(&self, selector: &str, digest: &[u8]) -> bool {
        self.core_hash_text_order
            .parse(selector)
            .is_ok_and(|expected| digest == expected)
    }

    async fn get_proto<T: Message + Default>(
        &self,
        path: &str,
        params: &[(&str, String)],
    ) -> Result<T, ChronikError> {
        let url = format!("{}{}", self.base_url, path);
        let mut req = self.http.get(&url).header(ACCEPT, PROTOBUF_MIME);
        if !params.is_empty() {
            req = req.query(params);
        }
        let resp = req.send().await?;
        decode_response(resp).await
    }

    async fn post_proto<Req: Message, Resp: Message + Default>(
        &self,
        path: &str,
        body: &Req,
        params: &[(&str, String)],
    ) -> Result<Resp, ChronikError> {
        let url = format!("{}{}", self.base_url, path);
        let mut req = self
            .http
            .post(&url)
            .header(ACCEPT, PROTOBUF_MIME)
            .header(CONTENT_TYPE, PROTOBUF_MIME)
            .body(body.encode_to_vec());
        if !params.is_empty() {
            req = req.query(params);
        }
        let resp = req.send().await?;
        decode_response(resp).await
    }
}

fn check_script_batch<'a>(
    scripts: &[NativeScript],
    rows: impl ExactSizeIterator<Item = Option<&'a proto::ScriptRef>>,
) -> Result<(), ChronikError> {
    if scripts.len() != rows.len()
        || !scripts.iter().zip(rows).all(|(expected, row)| {
            let (kind, payload) = expected.parts();
            row.is_some_and(|row| row.script_type == kind && row.payload.as_slice() == payload)
        })
    {
        return Err(ChronikError::InvalidScriptBatchResponse);
    }
    Ok(())
}

fn snapshot_params(snapshot_token: Option<&str>) -> Vec<(&'static str, String)> {
    match snapshot_token {
        Some(tok) => vec![("snapshot_token", tok.to_string())],
        None => Vec::new(),
    }
}

fn query_params(opts: QueryOptions<'_>) -> Vec<(&'static str, String)> {
    let mut params = Vec::new();
    if let Some(tok) = opts.snapshot_token {
        params.push(("snapshot_token", tok.to_string()));
    }
    if let Some(ps) = opts.page_size {
        params.push(("page_size", ps.to_string()));
    }
    if let Some(cur) = opts.cursor {
        params.push(("cursor", cur.to_string()));
    }
    params
}

async fn decode_response<T: Message + Default>(resp: reqwest::Response) -> Result<T, ChronikError> {
    let status = resp.status();
    let bytes = resp.bytes().await?;
    if status.is_success() {
        return Ok(T::decode(bytes.as_ref())?);
    }

    let (code, message) = decode_error_payload(bytes.as_ref());
    match status {
        StatusCode::CONFLICT => Err(ChronikError::StaleSnapshot { code, message }),
        StatusCode::NOT_FOUND => Err(ChronikError::NotFound { code, message }),
        StatusCode::SERVICE_UNAVAILABLE => Err(ChronikError::Unavailable { code, message }),
        other => Err(ChronikError::HttpStatus {
            status: other.as_u16(),
            code,
            message,
        }),
    }
}

fn decode_error_payload(bytes: &[u8]) -> (Option<String>, String) {
    if let Ok(err) = LotusError::decode(bytes) {
        if !err.code.is_empty() || !err.message.is_empty() {
            let code = if err.code.is_empty() {
                None
            } else {
                Some(err.code)
            };
            let message = if err.message.is_empty() {
                code.clone().unwrap_or_default()
            } else {
                err.message
            };
            return (code, message);
        }
    }
    if let Ok(err) = proto::Error::decode(bytes) {
        if !err.msg.is_empty() {
            return (None, err.msg);
        }
    }
    (None, String::from_utf8_lossy(bytes).into_owned())
}

fn check_block_transaction_count(count: u32) -> Result<(), ChronikError> {
    if count > MAX_BLOCK_TRANSACTIONS {
        return Err(ChronikError::InvalidBlockTransactionCount { count });
    }
    Ok(())
}

fn block_header_matches(block: &LotusBlockDetail, summary: &LotusBlockSummary) -> bool {
    let matches_summary = |prev_id: &[u8], time, size, height| {
        prev_id == summary.prev_id
            && time == summary.time
            && size == summary.size
            && height == summary.height
    };

    let typed = block.header.as_ref();
    if typed.is_some_and(|header| {
        !matches_summary(&header.prev_id, header.time, header.size, header.height)
    }) {
        return false;
    }

    if block.header_wire.is_empty() {
        return true;
    }
    let Ok(wire) = BlockHeader::decode(&block.header_wire) else {
        return false;
    };
    matches_summary(&wire.prev_id, wire.time, wire.size, wire.height)
        && typed.is_none_or(|header| {
            header.bits == wire.bits
                && header.nonce == wire.nonce
                && header.version == wire.version
                && header.tx_root == wire.tx_root
                && header.state_root == wire.state_root
        })
}

fn validate_output_amounts<'a>(
    outputs: impl IntoIterator<Item = &'a LotusOutputRecord>,
) -> Result<(), ChronikError> {
    if outputs
        .into_iter()
        .any(|output| output.value > MAX_MONEY_ATOMS)
    {
        return Err(ChronikError::InvalidOutputResponse);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use proto::TxMsgType;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    fn ws_tx_frame(txid: Hash32, msg_type: i32, tx_status: i32) -> Vec<u8> {
        proto::WsMsg {
            msg_type: Some(proto::ws_msg::MsgType::Tx(proto::MsgTx {
                msg_type,
                txid: txid.to_vec(),
                finalization_reason: None,
                tx_status,
            })),
        }
        .encode_to_vec()
    }

    #[test]
    fn decodes_freeze_thaw_and_confirmation_while_ignoring_unknown_tx_events() {
        let mut txid = [0; 32];
        txid[0] = 0x35;
        txid[31] = 0x9f;
        let status_change = TxMsgType::TxStatusChanged as i32;
        let sequence = [
            (status_change, TxStatus::Frozen as i32),
            (status_change, TxStatus::Unconfirmed as i32),
            (i32::MAX, TxStatus::Confirmed as i32),
            (status_change, TxStatus::Frozen as i32),
            (TxMsgType::TxConfirmed as i32, TxStatus::Unconfirmed as i32),
        ];
        let statuses = sequence.map(|(msg_type, status)| {
            decode_ws_tx_status(&ws_tx_frame(txid, msg_type, status)).unwrap()
        });
        assert_eq!(
            statuses,
            [
                Some(TxStatusUpdate {
                    txid,
                    status: TxStatus::Frozen
                }),
                Some(TxStatusUpdate {
                    txid,
                    status: TxStatus::Unconfirmed
                }),
                None,
                Some(TxStatusUpdate {
                    txid,
                    status: TxStatus::Frozen
                }),
                Some(TxStatusUpdate {
                    txid,
                    status: TxStatus::Confirmed
                }),
            ],
        );
        for invalid_status in [TxStatus::Confirmed as i32, i32::MAX] {
            assert_eq!(
                decode_ws_tx_status(&ws_tx_frame(txid, status_change, invalid_status)).unwrap(),
                None,
            );
        }
    }

    #[test]
    fn decodes_native_status_and_separate_pending_branch_items() {
        assert_eq!(
            proto::Tx::decode(&[0x88, 0x01, 0x02][..])
                .unwrap()
                .tx_status(),
            TxStatus::Confirmed,
        );
        assert_eq!(
            proto::ScriptUtxo::decode(&[0x78, 0x01][..])
                .unwrap()
                .tx_status(),
            TxStatus::Frozen,
        );
        assert_eq!(
            proto::Utxo::decode(&[0x58, 0x02][..]).unwrap().tx_status(),
            TxStatus::Confirmed,
        );
        assert_eq!(proto::Utxo::default().tx_status(), TxStatus::Unconfirmed);

        let page = BranchQueryResponse::decode(
            &[
                // Field 4: one confirmed record with value 7 and a creation height.
                0x22u8, 0x0b, 0x0a, 0x09, 0x20, 0x07, 0x72, 0x02, 0x10, 0x0b, 0x88, 0x01, 0x02,
                // Field 9: one frozen record with value 3 and an unconfirmed spend.
                0x4a, 0x0c, 0x0a, 0x0a, 0x20, 0x03, 0x88, 0x01, 0x01, 0x92, 0x01, 0x02, 0x10, 0x05,
            ][..],
        )
        .unwrap();
        assert_eq!(page.items.len(), 1);
        assert_eq!(page.unconfirmed_items.len(), 1);
        let confirmed = page.items[0].record.as_ref().unwrap();
        assert_eq!(confirmed.value, 7);
        assert_eq!(confirmed.tx_status(), TxStatus::Confirmed);
        assert_eq!(confirmed.creation.as_ref().unwrap().height, 11);
        let frozen = page.unconfirmed_items[0].record.as_ref().unwrap();
        assert_eq!(frozen.value, 3);
        assert_eq!(frozen.tx_status(), TxStatus::Frozen);
        assert!(frozen.creation.is_none());
        let spend: &LotusUnconfirmedSpend = frozen.unconfirmed_spend.as_ref().unwrap();
        assert_eq!(spend.input_index, 5);
        assert_eq!(spend.tx_status(), TxStatus::Unconfirmed);
    }

    fn sample_snapshot() -> LotusSnapshot {
        LotusSnapshot {
            chain_id: vec![0x96; 32],
            genesis: vec![0x01; 32],
            profile_id: vec![0x02; 32],
            tip: vec![0x03; 32],
            height: 100,
            service_epoch: vec![0xaa; 16],
            generation: 42,
        }
    }

    fn sample_coverage() -> LotusCoverage {
        LotusCoverage {
            from_height: 0,
            through_height: 100,
            complete: true,
            scope: "canonical_confirmed".into(),
        }
    }

    struct RawRequest {
        first_line: String,
        headers: String,
        body: Vec<u8>,
    }

    async fn spawn_mock_server<F>(handler: F) -> String
    where
        F: Fn(RawRequest) -> (u16, Vec<u8>) + Send + Sync + 'static,
    {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let handler = std::sync::Arc::new(handler);

        tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                let h = handler.clone();
                tokio::spawn(async move {
                    let mut buf = Vec::new();
                    let mut chunk = [0u8; 4096];
                    let header_end = loop {
                        let n = stream.read(&mut chunk).await.unwrap_or(0);
                        if n == 0 {
                            return;
                        }
                        buf.extend_from_slice(&chunk[..n]);
                        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                            break pos + 4;
                        }
                    };
                    let head_str = String::from_utf8_lossy(&buf[..header_end]).to_string();
                    let content_length: usize = head_str
                        .lines()
                        .find_map(|l| {
                            let (k, v) = l.split_once(':')?;
                            if k.eq_ignore_ascii_case("content-length") {
                                v.trim().parse().ok()
                            } else {
                                None
                            }
                        })
                        .unwrap_or(0);
                    while buf.len() < header_end + content_length {
                        let n = stream.read(&mut chunk).await.unwrap_or(0);
                        if n == 0 {
                            break;
                        }
                        buf.extend_from_slice(&chunk[..n]);
                    }
                    let first_line = head_str.lines().next().unwrap_or("").to_string();
                    let body = buf[header_end..header_end + content_length].to_vec();
                    let (status, resp_body) = h(RawRequest {
                        first_line,
                        headers: head_str,
                        body,
                    });
                    let reason = match status {
                        200 => "OK",
                        400 => "Bad Request",
                        404 => "Not Found",
                        409 => "Conflict",
                        503 => "Service Unavailable",
                        _ => "Error",
                    };
                    let mut resp = format!(
                        "HTTP/1.1 {status} {reason}\r\nContent-Type: {PROTOBUF_MIME}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        resp_body.len()
                    )
                    .into_bytes();
                    resp.extend_from_slice(&resp_body);
                    let _ = stream.write_all(&resp).await;
                });
            }
        });

        format!("http://{addr}")
    }

    #[tokio::test]
    async fn recovers_a_status_missed_during_disconnect_from_http() {
        let mut txid = [0x25; 32];
        txid[0] = 0x12;
        txid[31] = 0x9f;
        let last_event = ws_tx_frame(
            txid,
            TxMsgType::TxStatusChanged as i32,
            TxStatus::Frozen as i32,
        );
        let watched = decode_ws_tx_status(&last_event).unwrap().unwrap();
        assert_eq!(watched.txid, txid);
        assert_eq!(watched.status, TxStatus::Frozen);

        let expected_path = format!("GET /tx/{} HTTP/1.1", NODE_HASH_TEXT_ORDER.format(&txid));
        let source = spawn_mock_server(move |req| {
            assert_eq!(req.first_line, expected_path);
            let tx = proto::Tx {
                txid: txid.to_vec(),
                tx_status: TxStatus::Confirmed as i32,
                ..Default::default()
            };
            (200, tx.encode_to_vec())
        })
        .await;
        let client = ChronikClient::new(source);
        assert_eq!(client.hash_text_order(), NodeHashTextOrder::Reversed);
        let current = client.core_tx_by_digest(&watched.txid).await.unwrap();
        assert_eq!(current.tx_status(), TxStatus::Confirmed);
    }

    #[tokio::test]
    async fn native_script_routes_preserve_mint_inputs_and_token_value() {
        let mut branch = [0; 32];
        branch[0] = 0x21;
        branch[31] = 0x72;
        let mut asset = [0; 32];
        asset[0] = 0x0e;
        asset[31] = 0x18;
        let group = NativeScript::Branch(branch);
        let alias = NativeScript::Taproot(branch);
        let token_group = NativeScript::Asset(asset);
        let scripts = [group, alias, token_group];
        let refs: Vec<_> = scripts.iter().map(NativeScript::reference).collect();

        for (use_default, order) in [
            (true, NodeHashTextOrder::Reversed),
            (false, NodeHashTextOrder::Digest),
        ] {
            let token = proto::Token {
                token_id: order.format(&asset),
                atoms: 4_567_891,
                entry_idx: -1,
                ..Default::default()
            };
            let tx = proto::Tx {
                inputs: vec![
                    proto::TxInput {
                        sats: 12_284,
                        ..Default::default()
                    },
                    proto::TxInput {
                        prev_out: Some(proto::OutPoint {
                            txid: asset.to_vec(),
                            out_idx: 0,
                        }),
                        is_mint: true,
                        ..Default::default()
                    },
                    proto::TxInput {
                        token: Some(token.clone()),
                        ..Default::default()
                    },
                ],
                outputs: vec![proto::TxOutput {
                    token: Some(token.clone()),
                    ..Default::default()
                }],
                ..Default::default()
            };
            let history = proto::TxHistoryPage {
                txs: vec![tx.clone()],
                num_txs: 1,
                num_pages: 1,
            };
            let utxos = proto::ScriptUtxos {
                utxos: vec![
                    proto::ScriptUtxo {
                        sats: 1_000_001,
                        ..Default::default()
                    },
                    proto::ScriptUtxo {
                        token: Some(token),
                        ..Default::default()
                    },
                ],
                ..Default::default()
            };
            let refs_for_server = refs.clone();
            let url = spawn_mock_server(move |request| {
                let branch_hex = order.format(&branch);
                let asset_hex = order.format(&asset);
                if request.first_line
                    == format!(
                        "GET /script/branch/{branch_hex}/history?page=2&page_size=5 HTTP/1.1"
                    )
                    || request.first_line
                        == format!("GET /script/taproot/{branch_hex}/confirmed-txs HTTP/1.1")
                    || request.first_line
                        == format!("GET /script/asset/{asset_hex}/unconfirmed-txs HTTP/1.1")
                {
                    return (200, history.encode_to_vec());
                }
                if request.first_line == format!("GET /script/branch/{branch_hex}/utxos HTTP/1.1") {
                    return (200, utxos.encode_to_vec());
                }
                if request.first_line == "POST /script/batch/utxos HTTP/1.1" {
                    let body =
                        proto::ScriptBatchUtxosRequest::decode(request.body.as_slice()).unwrap();
                    assert_eq!(body.params.unwrap().scripts, refs_for_server);
                    let rows = refs_for_server
                        .iter()
                        .map(|script| proto::ScriptBatchUtxosRow {
                            script: Some(script.clone()),
                            utxos: Some(utxos.clone()),
                        })
                        .collect();
                    return (
                        200,
                        proto::ScriptBatchUtxosResponse { rows }.encode_to_vec(),
                    );
                }
                if request.first_line == "POST /script/batch/summary HTTP/1.1" {
                    let body =
                        proto::ScriptBatchSummaryRequest::decode(request.body.as_slice()).unwrap();
                    let requested = body.params.unwrap().scripts;
                    let mut rows: Vec<_> = refs_for_server
                        .iter()
                        .map(|script| proto::ScriptBatchSummaryRow {
                            script: Some(script.clone()),
                            num_txs: 1,
                            num_utxos: 2,
                            latest_tx: Some(tx.clone()),
                        })
                        .collect();
                    if requested == refs_for_server {
                        return (
                            200,
                            proto::ScriptBatchSummaryResponse { rows }.encode_to_vec(),
                        );
                    }
                    rows.pop();
                    return (
                        200,
                        proto::ScriptBatchSummaryResponse { rows }.encode_to_vec(),
                    );
                }
                panic!("unexpected route for {order:?}: {}", request.first_line);
            })
            .await;
            let client = if use_default {
                ChronikClient::new(url)
            } else {
                ChronikClient::new(url).with_core_hash_text_order(order)
            };
            assert_eq!(client.hash_text_order(), order);
            for (script, kind, page, page_size) in [
                (group, ScriptHistory::All, Some(2), Some(5)),
                (alias, ScriptHistory::Confirmed, None, None),
                (token_group, ScriptHistory::Unconfirmed, Some(2), Some(5)),
            ] {
                let history = client
                    .native_script_history(script, kind, page, page_size)
                    .await
                    .unwrap();
                let tx = history.txs.first().unwrap();
                assert_eq!(
                    tx.inputs
                        .iter()
                        .map(|input| input.is_mint)
                        .collect::<Vec<_>>(),
                    [false, true, false]
                );
                let mint = &tx.inputs[1];
                assert_eq!(mint.prev_out.as_ref().unwrap().txid, asset);
                assert!(mint.output_script.is_empty());
                assert_eq!(mint.sats, 0);
                assert_eq!(tx.inputs[2].token.as_ref().unwrap().atoms, 4_567_891);
                assert_eq!(tx.outputs[0].sats, 0);
                assert!(tx.outputs[0].token.as_ref().unwrap().token_type.is_none());
            }
            let coins = client.native_script_utxos(group).await.unwrap().utxos;
            assert_eq!(coins.iter().map(|coin| coin.sats).sum::<i64>(), 1_000_001);
            assert_eq!(coins[1].token.as_ref().unwrap().atoms, 4_567_891);
            assert!(coins[1].token.as_ref().unwrap().token_type.is_none());
            let batch = client.native_script_batch_utxos(&scripts).await.unwrap();
            assert_eq!(batch.rows[2].utxos.as_ref().unwrap().utxos, coins);
            let summary = client.native_script_batch_summary(&scripts).await.unwrap();
            assert!(summary.rows[0].latest_tx.as_ref().unwrap().inputs[1].is_mint);
            assert!(matches!(
                client.native_script_batch_summary(&[token_group]).await,
                Err(ChronikError::InvalidScriptBatchResponse)
            ));
        }
    }

    #[tokio::test]
    async fn core_tx_formats_digest_inputs_and_preserves_proto_bytes() {
        let digest = std::array::from_fn(|index| index as u8);
        let reversed_hex = "1f1e1d1c1b1a191817161514131211100f0e0d0c0b0a09080706050403020100";
        let uppercase = reversed_hex.to_ascii_uppercase();
        let core_path = format!("GET /tx/{reversed_hex} HTTP/1.1");
        let raw_path = format!("GET /tx/{uppercase} HTTP/1.1");
        let raw_tx_path = format!("GET /raw-tx/{reversed_hex} HTTP/1.1");
        let native_path = format!("GET /explorer/transactions/by-id/{reversed_hex} HTTP/1.1");
        let tx = proto::Tx {
            txid: digest.to_vec(),
            version: 7,
            ..Default::default()
        };
        let raw_tx = proto::Tx {
            version: 1,
            ..tx.clone()
        };
        let raw_wire = proto::RawTx {
            raw_tx: vec![0x07, 0x00, 0x00, 0x00],
        };
        let body = tx.encode_to_vec();
        let raw_body = raw_tx.encode_to_vec();
        let raw_wire_body = raw_wire.encode_to_vec();
        let native_body = LotusTxResponse {
            tx: Some(LotusTxDetail {
                summary: Some(LotusTxSummary {
                    txid: digest.to_vec(),
                    ..Default::default()
                }),
                ..Default::default()
            }),
            ..Default::default()
        }
        .encode_to_vec();
        let url = spawn_mock_server(move |req| match req.first_line {
            path if path == core_path => (200, body.clone()),
            path if path == raw_path => (200, raw_body.clone()),
            path if path == raw_tx_path => (200, raw_wire_body.clone()),
            path if path == native_path => (200, native_body.clone()),
            path => panic!("unexpected request: {path}"),
        })
        .await;
        let client = ChronikClient::new(url);
        assert_eq!(client.core_tx_by_digest(&digest).await.unwrap(), tx);
        assert_eq!(client.core_tx(&uppercase).await.unwrap(), raw_tx);
        assert_eq!(
            client.core_raw_tx_by_digest(&digest).await.unwrap(),
            raw_wire
        );
        client.transaction_by_id(reversed_hex, None).await.unwrap();
        client
            .transaction_by_id_digest(&digest, None)
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn digest_order_core_tx_preserves_raw_selectors_and_checks_reply_bytes() {
        let digest = std::array::from_fn(|index| index as u8);
        let digest_hex = "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f";
        let uppercase = digest_hex.to_ascii_uppercase();
        let core_path = format!("GET /tx/{digest_hex} HTTP/1.1");
        let raw_path = format!("GET /tx/{uppercase} HTTP/1.1");
        let raw_tx_path = format!("GET /raw-tx/{digest_hex} HTTP/1.1");
        let native_path = format!("GET /explorer/transactions/by-id/{digest_hex} HTTP/1.1");
        let tx = proto::Tx {
            txid: digest.to_vec(),
            version: 7,
            ..Default::default()
        };
        let raw_tx = proto::Tx {
            version: 1,
            ..tx.clone()
        };
        let raw_wire = proto::RawTx {
            raw_tx: vec![0x07, 0x00, 0x00, 0x00],
        };
        let wrong_tx = proto::Tx {
            txid: digest.iter().rev().copied().collect(),
            ..tx.clone()
        };
        let body = tx.encode_to_vec();
        let raw_body = raw_tx.encode_to_vec();
        let raw_wire_body = raw_wire.encode_to_vec();
        let native_body = LotusTxResponse {
            tx: Some(LotusTxDetail {
                summary: Some(LotusTxSummary {
                    txid: digest.to_vec(),
                    ..Default::default()
                }),
                ..Default::default()
            }),
            ..Default::default()
        }
        .encode_to_vec();
        let wrong_body = wrong_tx.encode_to_vec();
        let url = spawn_mock_server(move |req| match req.first_line {
            path if path == core_path => (200, body.clone()),
            path if path == raw_path => (200, raw_body.clone()),
            path if path == raw_tx_path => (200, raw_wire_body.clone()),
            path if path == native_path => (200, native_body.clone()),
            path => panic!("unexpected request: {path}"),
        })
        .await;
        let client = ChronikClient::new(url).with_core_hash_text_order(NodeHashTextOrder::Digest);
        assert_eq!(client.core_tx_by_digest(&digest).await.unwrap(), tx);
        assert_eq!(client.core_tx(&uppercase).await.unwrap(), raw_tx);
        assert_eq!(
            client.core_raw_tx_by_digest(&digest).await.unwrap(),
            raw_wire
        );
        client.transaction_by_id(digest_hex, None).await.unwrap();
        client
            .transaction_by_id_digest(&digest, None)
            .await
            .unwrap();

        let url = spawn_mock_server(move |req| {
            assert_eq!(req.first_line, format!("GET /tx/{digest_hex} HTTP/1.1"));
            (200, wrong_body.clone())
        })
        .await;
        let client = ChronikClient::new(url).with_core_hash_text_order(NodeHashTextOrder::Digest);
        assert!(matches!(
            client.core_tx_by_digest(&digest).await,
            Err(ChronikError::InvalidTransactionResponse)
        ));
    }

    #[tokio::test]
    async fn core_tx_rejects_a_different_digest_in_a_successful_reply() {
        let requested = std::array::from_fn(|index| index as u8);
        for (use_default, order) in [
            (true, NodeHashTextOrder::Reversed),
            (false, NodeHashTextOrder::Digest),
        ] {
            let route_hex = order.format(&requested);
            let uppercase = route_hex.to_ascii_uppercase();
            let core_path = format!("GET /tx/{route_hex} HTTP/1.1");
            let raw_path = format!("GET /tx/{uppercase} HTTP/1.1");
            let body = proto::Tx {
                txid: requested.iter().rev().copied().collect(),
                version: 7,
                ..Default::default()
            }
            .encode_to_vec();
            let url = spawn_mock_server(move |req| {
                assert!(req.first_line == core_path || req.first_line == raw_path);
                (200, body.clone())
            })
            .await;
            let client = if use_default {
                ChronikClient::new(url)
            } else {
                ChronikClient::new(url).with_core_hash_text_order(order)
            };
            assert!(matches!(
                client.core_tx_by_digest(&requested).await,
                Err(ChronikError::InvalidTransactionResponse)
            ));
            assert!(matches!(
                client.core_tx(&uppercase).await,
                Err(ChronikError::InvalidTransactionResponse)
            ));
        }
    }

    #[tokio::test]
    async fn core_block_preserves_exact_wire_totals() {
        let fixture: serde_json::Value = serde_json::from_str(include_str!(
            "../../../../fixtures/chronik-block-totals.json"
        ))
        .unwrap();
        let totals = &fixture["totals"];
        let amount = |key: &str| totals[key].as_str().unwrap();
        let block = proto::Block {
            block_info: Some(proto::BlockInfo {
                hash: (0..32).collect(),
                height: 10,
                sum_input_sats: amount("spent_atoms").into(),
                sum_coinbase_output_sats: amount("reward_atoms").into(),
                sum_normal_output_sats: amount("sent_atoms").into(),
                sum_burned_sats: amount("burned_atoms").into(),
                ..Default::default()
            }),
        };
        let body = block.encode_to_vec();
        let url = spawn_mock_server(move |req| {
            assert_eq!(req.first_line, "GET /block/10 HTTP/1.1");
            (200, body.clone())
        })
        .await;
        let decoded = ChronikClient::new(url)
            .core_block_by_height(10)
            .await
            .unwrap();
        assert_eq!(decoded, block);
    }

    #[tokio::test]
    async fn core_block_rejects_missing_or_mismatched_identity() {
        let cases = [
            (
                "mismatched height",
                Some(proto::BlockInfo {
                    height: 11,
                    hash: vec![1; 32],
                    ..Default::default()
                }),
            ),
            (
                "negative height",
                Some(proto::BlockInfo {
                    height: -1,
                    hash: vec![1; 32],
                    ..Default::default()
                }),
            ),
            (
                "missing hash",
                Some(proto::BlockInfo {
                    height: 10,
                    ..Default::default()
                }),
            ),
            (
                "short hash",
                Some(proto::BlockInfo {
                    height: 10,
                    hash: vec![1; 31],
                    ..Default::default()
                }),
            ),
            ("missing block info", None),
        ];
        for (description, block_info) in cases {
            let body = proto::Block { block_info }.encode_to_vec();
            let url = spawn_mock_server(move |req| {
                assert_eq!(req.first_line, "GET /block/10 HTTP/1.1");
                (200, body.clone())
            })
            .await;
            let result = ChronikClient::new(url).core_block_by_height(10).await;
            assert!(
                matches!(
                    result,
                    Err(ChronikError::InvalidBlockResponse { height: 10 })
                ),
                "{description}: {result:?}"
            );
        }
    }

    #[tokio::test]
    async fn native_block_details_must_match_the_selected_height_or_id() {
        let digest = std::array::from_fn(|index| index as u8);
        let digest_id = NodeHashTextOrder::Digest.format(&digest);
        let reversed_id = NodeHashTextOrder::Reversed.format(&digest);
        let routes = [
            "GET /explorer/blocks/by-height/0?snapshot_token=snap-42 HTTP/1.1".to_string(),
            "GET /explorer/blocks/by-height/1?snapshot_token=snap-42 HTTP/1.1".to_string(),
            format!("GET /explorer/blocks/{digest_id}?snapshot_token=snap-42 HTTP/1.1"),
            format!("GET /explorer/blocks/{reversed_id}?snapshot_token=snap-42 HTTP/1.1"),
        ];
        let response = LotusBlockResponse {
            snapshot_token: "snap-42".into(),
            block: Some(LotusBlockDetail {
                summary: Some(LotusBlockSummary {
                    block_id: digest.to_vec(),
                    height: 0,
                    ..Default::default()
                }),
                ..Default::default()
            }),
            ..Default::default()
        };
        let body = response.encode_to_vec();
        let url = spawn_mock_server(move |req| {
            assert!(routes.contains(&req.first_line));
            (200, body.clone())
        })
        .await;
        for (client, matching, opposite) in [
            (ChronikClient::new(&url), &reversed_id, &digest_id),
            (
                ChronikClient::new(&url).with_core_hash_text_order(NodeHashTextOrder::Digest),
                &digest_id,
                &reversed_id,
            ),
        ] {
            assert_eq!(
                client.block_by_height(0, Some("snap-42")).await.unwrap(),
                response
            );
            assert_eq!(
                client.block_by_id(matching, Some("snap-42")).await.unwrap(),
                response
            );
            assert_eq!(
                client
                    .block_by_digest(&digest, Some("snap-42"))
                    .await
                    .unwrap(),
                response
            );
            let rejected = [
                client.block_by_height(1, Some("snap-42")).await,
                client.block_by_id(opposite, Some("snap-42")).await,
            ]
            .map(|result| matches!(result, Err(ChronikError::InvalidBlockDetailResponse)));
            assert_eq!(rejected, [true, true], "wrong height and opposite-order ID");
        }
    }

    #[tokio::test]
    async fn native_block_details_require_consistent_header_projections() {
        let archive: serde_json::Value = serde_json::from_str(include_str!(
            "../../../../../tools/lotus-v2-reference/fixtures/regtest_node_blocks.json"
        ))
        .unwrap();
        let capture = &archive["blocks"][0];
        let bytes = hex::decode(capture["wire"].as_str().unwrap()).unwrap();
        let wire = bytes[..134].to_vec();
        let height = capture["height"].as_u64().unwrap();
        let size = bytes.len() as u64;
        let time = u64::from_le_bytes(wire[36..44].try_into().unwrap()) & 0xffff_ffff_ffff;
        let header = LotusBlockHeader {
            prev_id: wire[..32].to_vec(),
            bits: u32::from_le_bytes(wire[32..36].try_into().unwrap()),
            time,
            nonce: u64::from_le_bytes(wire[42..50].try_into().unwrap()),
            version: u32::from_le_bytes(wire[50..54].try_into().unwrap()),
            size,
            height,
            tx_root: wire[70..102].to_vec(),
            state_root: wire[102..134].to_vec(),
        };
        let summary = LotusBlockSummary {
            block_id: vec![0x27; 32],
            prev_id: header.prev_id.clone(),
            height,
            time,
            size,
            ..Default::default()
        };
        let matching = LotusBlockDetail {
            summary: Some(summary),
            header: Some(header),
            header_wire: wire,
            ..Default::default()
        };

        let mut changed_wire = matching.clone();
        changed_wire.header_wire[42] ^= 1;
        let mut changed_summary = matching.clone();
        changed_summary.summary.as_mut().unwrap().size += 1;
        let mut typed_only = matching.clone();
        typed_only.header_wire.clear();
        let mut changed_typed = typed_only.clone();
        changed_typed.header.as_mut().unwrap().time += 1;
        let mut short_wire = matching.clone();
        short_wire.header_wire.pop();

        for (case, block, expected) in [
            ("matching", matching.clone(), true),
            ("changed wire", changed_wire, false),
            ("changed summary", changed_summary, false),
            ("typed only", typed_only, true),
            ("changed typed", changed_typed, false),
            ("short wire", short_wire, false),
        ] {
            let reply = LotusBlockResponse {
                block: Some(block),
                snapshot_token: "snap-42".into(),
                ..Default::default()
            }
            .encode_to_vec();
            let url = spawn_mock_server(move |req| {
                assert_eq!(
                    req.first_line,
                    format!(
                        "GET /explorer/blocks/by-height/{height}?snapshot_token=snap-42 HTTP/1.1"
                    ),
                );
                (200, reply.clone())
            })
            .await;
            let result = ChronikClient::new(url)
                .block_by_height(height, Some("snap-42"))
                .await;
            if expected {
                assert!(result.is_ok(), "{case}: {result:?}");
            } else {
                assert!(
                    matches!(result, Err(ChronikError::InvalidBlockDetailResponse)),
                    "{case}"
                );
            }
        }

        let max_transactions = 1 << 25;
        for count in [max_transactions, max_transactions + 1] {
            let mut block = matching.clone();
            let original = block.summary.clone().unwrap();
            block.summary.as_mut().unwrap().tx_count = count;
            let list = LotusBlocksResponse {
                items: vec![original, block.summary.clone().unwrap()],
                snapshot_token: "snap-42".into(),
                ..Default::default()
            }
            .encode_to_vec();
            let detail = LotusBlockResponse {
                block: Some(block),
                snapshot_token: "snap-42".into(),
                ..Default::default()
            }
            .encode_to_vec();
            let url = spawn_mock_server(move |req| {
                let height_path = format!(
                    "GET /explorer/blocks/by-height/{height}?snapshot_token=snap-42 HTTP/1.1"
                );
                let body = match req.first_line.as_str() {
                    "GET /explorer/blocks?snapshot_token=snap-42 HTTP/1.1" => &list,
                    path if path == height_path => &detail,
                    path => panic!("unexpected request: {path}"),
                };
                (200, body.clone())
            })
            .await;
            let client = ChronikClient::new(url);
            let detail = client.block_by_height(height, Some("snap-42")).await;
            let list = client
                .blocks(QueryOptions {
                    snapshot_token: Some("snap-42"),
                    ..Default::default()
                })
                .await;
            if count == max_transactions {
                assert_eq!(
                    detail.unwrap().block.unwrap().summary.unwrap().tx_count,
                    count
                );
                let rows = list.unwrap().items;
                assert_eq!([rows[0].tx_count, rows[1].tx_count], [0, count]);
            } else {
                for (route, result) in [("detail", detail.map(drop)), ("list", list.map(drop))] {
                    assert!(
                        matches!(result, Err(ChronikError::InvalidBlockTransactionCount { count: reported }) if reported == count),
                        "{route}: {result:?}"
                    );
                }
            }
        }
    }

    #[tokio::test]
    async fn native_block_details_require_a_summary_and_complete_id() {
        let id = NODE_HASH_TEXT_ORDER.format(&[0; 32]);
        for block in [
            None,
            Some(LotusBlockDetail::default()),
            Some(LotusBlockDetail {
                summary: Some(LotusBlockSummary::default()),
                ..Default::default()
            }),
            Some(LotusBlockDetail {
                summary: Some(LotusBlockSummary {
                    block_id: vec![0; 31],
                    ..Default::default()
                }),
                ..Default::default()
            }),
        ] {
            let body = LotusBlockResponse {
                block,
                ..Default::default()
            }
            .encode_to_vec();
            let id_route = format!("GET /explorer/blocks/{id} HTTP/1.1");
            let url = spawn_mock_server(move |req| {
                assert!(
                    req.first_line == "GET /explorer/blocks/by-height/0 HTTP/1.1"
                        || req.first_line == id_route
                );
                (200, body.clone())
            })
            .await;
            let client = ChronikClient::new(url);
            assert!(matches!(
                client.block_by_height(0, None).await,
                Err(ChronikError::InvalidBlockDetailResponse)
            ));
            assert!(matches!(
                client.block_by_id(&id, None).await,
                Err(ChronikError::InvalidBlockDetailResponse)
            ));
        }
    }

    #[tokio::test]
    async fn native_block_details_preserve_http_not_found() {
        let id = NODE_HASH_TEXT_ORDER.format(&[0; 32]);
        let id_route = format!("GET /explorer/blocks/{id} HTTP/1.1");
        let body = LotusError {
            code: "not_in_covered_chain".into(),
            message: "block missing".into(),
            ..Default::default()
        }
        .encode_to_vec();
        let url = spawn_mock_server(move |req| {
            assert!(
                req.first_line == "GET /explorer/blocks/by-height/100 HTTP/1.1"
                    || req.first_line == id_route
            );
            (404, body.clone())
        })
        .await;
        let client = ChronikClient::new(url);
        for result in [
            client.block_by_height(100, None).await,
            client.block_by_id(&id, None).await,
        ] {
            assert!(matches!(
                result,
                Err(ChronikError::NotFound { code: Some(code), message })
                    if code == "not_in_covered_chain" && message == "block missing"
            ));
        }
    }

    #[tokio::test]
    async fn native_block_page_binds_transaction_locations_when_present() {
        let digest = std::array::from_fn(|index| index as u8);
        let matching = LotusTxSummary {
            location: Some(LotusBlockTxLocation {
                block_id: digest.to_vec(),
                ..Default::default()
            }),
            ..Default::default()
        };
        let foreign = LotusTxSummary {
            location: Some(LotusBlockTxLocation {
                block_id: digest.iter().rev().copied().collect(),
                ..Default::default()
            }),
            ..Default::default()
        };
        for (use_default, order) in [
            (true, NodeHashTextOrder::Reversed),
            (false, NodeHashTextOrder::Digest),
        ] {
            let id = order.format(&digest);
            for (items, valid) in [
                (vec![matching.clone()], true),
                (vec![matching.clone(), foreign.clone()], false),
                (vec![matching.clone(), LotusTxSummary::default()], false),
                (vec![], true),
            ] {
                let response = LotusBlockTxsResponse {
                    snapshot_token: "snap-42".into(),
                    items,
                    exhausted: true,
                    ..Default::default()
                };
                let body = response.encode_to_vec();
                let expected_path = format!(
                    "GET /explorer/blocks/{id}/transactions?snapshot_token=snap-42&page_size=2&cursor=c1 HTTP/1.1"
                );
                let url = spawn_mock_server(move |req| {
                    assert_eq!(req.first_line, expected_path);
                    (200, body.clone())
                })
                .await;
                let client = if use_default {
                    ChronikClient::new(url)
                } else {
                    ChronikClient::new(url).with_core_hash_text_order(order)
                };
                let result = client
                    .block_transactions_by_digest(
                        &digest,
                        QueryOptions {
                            snapshot_token: Some("snap-42"),
                            page_size: Some(2),
                            cursor: Some("c1"),
                        },
                    )
                    .await;
                if valid {
                    assert_eq!(result.unwrap(), response);
                } else {
                    assert!(matches!(
                        result,
                        Err(ChronikError::InvalidBlockTransactionsResponse)
                    ));
                }
            }
        }
    }

    #[tokio::test]
    async fn native_output_reply_must_identify_the_requested_outpoint() {
        let digest = std::array::from_fn(|index| index as u8);
        let digest_txid = NodeHashTextOrder::Digest.format(&digest);
        let reversed_txid = NodeHashTextOrder::Reversed.format(&digest);
        let routes = [
            format!("GET /outputs/{digest_txid}/0?snapshot_token=snap-42 HTTP/1.1"),
            format!("GET /outputs/{digest_txid}/1?snapshot_token=snap-42 HTTP/1.1"),
            format!("GET /outputs/{reversed_txid}/0?snapshot_token=snap-42 HTTP/1.1"),
            format!("GET /outputs/{reversed_txid}/1?snapshot_token=snap-42 HTTP/1.1"),
        ];
        let response = LotusOutputResponse {
            snapshot_token: "snap-42".into(),
            output: Some(LotusOutputRecord {
                txid: digest.to_vec(),
                out_idx: 0,
                ..Default::default()
            }),
            ..Default::default()
        };
        let body = response.encode_to_vec();
        let url = spawn_mock_server(move |req| {
            assert!(routes.contains(&req.first_line));
            (200, body.clone())
        })
        .await;
        for (client, matching, opposite) in [
            (ChronikClient::new(&url), &reversed_txid, &digest_txid),
            (
                ChronikClient::new(&url).with_core_hash_text_order(NodeHashTextOrder::Digest),
                &digest_txid,
                &reversed_txid,
            ),
        ] {
            assert_eq!(
                client
                    .output_by_outpoint(matching, 0, Some("snap-42"))
                    .await
                    .unwrap(),
                response
            );
            assert_eq!(
                client
                    .output_by_outpoint_digest(&digest, 0, Some("snap-42"))
                    .await
                    .unwrap(),
                response
            );
            for (selector, index) in [(matching, 1), (opposite, 0)] {
                assert!(matches!(
                    client
                        .output_by_outpoint(selector, index, Some("snap-42"))
                        .await,
                    Err(ChronikError::InvalidOutputResponse)
                ));
            }
        }
    }

    #[tokio::test]
    async fn native_output_routes_enforce_the_single_amount_cap() {
        let digest = std::array::from_fn(|index| index as u8);
        let txid = NODE_HASH_TEXT_ORDER.format(&digest);
        let token_id: Hash32 = std::array::from_fn(|index| (0x80 + index) as u8);
        let maximum = 1_u64 << 62;
        let request = BranchQueryRequest {
            any_branch: vec![vec![0xaa; 32]],
            ..Default::default()
        };
        for value in [maximum, maximum + 1] {
            let url = spawn_mock_server(move |req| {
                let output = LotusOutputRecord {
                    txid: digest.to_vec(),
                    value,
                    branches: vec![vec![0xaa; 32]],
                    ..Default::default()
                };
                let body = match req.first_line.as_str() {
                    line if line.starts_with("GET /outputs/") => LotusOutputResponse {
                        output: Some(output),
                        ..Default::default()
                    }
                    .encode_to_vec(),
                    "POST /branches/utxos HTTP/1.1" | "POST /branches/outputs HTTP/1.1" => {
                        BranchQueryResponse {
                            items: vec![BranchMatch {
                                record: Some(output),
                                ..Default::default()
                            }],
                            ..Default::default()
                        }
                        .encode_to_vec()
                    }
                    line if line.starts_with("GET /explorer/assets/") => {
                        LotusAssetOutputsResponse {
                            items: vec![LotusOutputRecord {
                                has_token: true,
                                token_id: token_id.to_vec(),
                                ..output
                            }],
                            ..Default::default()
                        }
                        .encode_to_vec()
                    }
                    line if line.ends_with("/inputs HTTP/1.1") => LotusTxInputsResponse {
                        items: vec![LotusTxInputRecord {
                            resolved_coin: Some(LotusResolvedCoin {
                                output: Some(output),
                                ..Default::default()
                            }),
                            ..Default::default()
                        }],
                        ..Default::default()
                    }
                    .encode_to_vec(),
                    line if line.ends_with("/outputs HTTP/1.1") => LotusTxOutputsResponse {
                        items: vec![LotusOutputRecord {
                            is_legacy: true,
                            legacy_script: vec![0x51],
                            branches: vec![],
                            ..output
                        }],
                        ..Default::default()
                    }
                    .encode_to_vec(),
                    line => panic!("unexpected request: {line}"),
                };
                (200, body)
            })
            .await;
            let client = ChronikClient::new(url);
            let outpoint = client.output_by_outpoint(&txid, 0, None).await;
            let utxos = client.branch_utxos(&request, None).await;
            let branch_outputs = client.branch_outputs(&request, None).await;
            let inputs = client
                .transaction_inputs(&txid, QueryOptions::default())
                .await;
            let outputs = client
                .transaction_outputs(&txid, QueryOptions::default())
                .await;
            let asset = client
                .asset_outputs_by_digest(&token_id, QueryOptions::default())
                .await;
            let results = [
                ("outpoint", outpoint.map(|r| r.output.unwrap().value)),
                (
                    "branch UTXOs",
                    utxos.map(|r| r.items[0].record.as_ref().unwrap().value),
                ),
                (
                    "branch outputs",
                    branch_outputs.map(|r| r.items[0].record.as_ref().unwrap().value),
                ),
                (
                    "resolved coins",
                    inputs.map(|r| {
                        let coin = r.items[0].resolved_coin.as_ref().unwrap();
                        coin.output.as_ref().unwrap().value
                    }),
                ),
                ("transaction outputs", outputs.map(|r| r.items[0].value)),
                ("asset outputs", asset.map(|r| r.items[0].value)),
            ];
            for (route, result) in results {
                if value == maximum {
                    assert_eq!(result.unwrap(), maximum, "{route}");
                } else {
                    assert!(
                        matches!(result, Err(ChronikError::InvalidOutputResponse)),
                        "{route}: {result:?}"
                    );
                }
            }
        }
    }

    #[tokio::test]
    async fn native_transaction_reply_must_match_the_selected_id_or_hash() {
        let txid = std::array::from_fn(|index| index as u8);
        let txhash = std::array::from_fn(|index| (0x40 + index) as u8);
        let reversed_id = NodeHashTextOrder::Reversed.format(&txid);
        let reversed_hash = NodeHashTextOrder::Reversed.format(&txhash);
        let digest_id = NodeHashTextOrder::Digest.format(&txid);
        let digest_hash = NodeHashTextOrder::Digest.format(&txhash);
        let routes = [
            format!("GET /explorer/transactions/by-id/{reversed_id}?snapshot_token=snap-42 HTTP/1.1"),
            format!("GET /explorer/transactions/by-id/{reversed_hash}?snapshot_token=snap-42 HTTP/1.1"),
            format!("GET /explorer/transactions/by-id/{digest_id}?snapshot_token=snap-42 HTTP/1.1"),
            format!("GET /explorer/transactions/by-id/{digest_hash}?snapshot_token=snap-42 HTTP/1.1"),
            format!("GET /explorer/transactions/by-hash/{reversed_hash}?snapshot_token=snap-42 HTTP/1.1"),
            format!("GET /explorer/transactions/by-hash/{reversed_id}?snapshot_token=snap-42 HTTP/1.1"),
            format!("GET /explorer/transactions/by-hash/{digest_hash}?snapshot_token=snap-42 HTTP/1.1"),
            format!("GET /explorer/transactions/by-hash/{digest_id}?snapshot_token=snap-42 HTTP/1.1"),
        ];
        let response = LotusTxResponse {
            snapshot_token: "snap-42".into(),
            tx: Some(LotusTxDetail {
                summary: Some(LotusTxSummary {
                    txid: txid.to_vec(),
                    txhash: txhash.to_vec(),
                    ..Default::default()
                }),
                ..Default::default()
            }),
            ..Default::default()
        };
        let body = response.encode_to_vec();
        let url = spawn_mock_server(move |req| {
            assert!(
                routes.contains(&req.first_line),
                "unexpected {}",
                req.first_line
            );
            (200, body.clone())
        })
        .await;
        for (client, id_hex, hash_hex, opposite_id, opposite_hash) in [
            (
                ChronikClient::new(&url),
                &reversed_id,
                &reversed_hash,
                &digest_id,
                &digest_hash,
            ),
            (
                ChronikClient::new(&url).with_core_hash_text_order(NodeHashTextOrder::Digest),
                &digest_id,
                &digest_hash,
                &reversed_id,
                &reversed_hash,
            ),
        ] {
            assert_eq!(
                client
                    .transaction_by_id(id_hex, Some("snap-42"))
                    .await
                    .unwrap(),
                response
            );
            assert_eq!(
                client
                    .transaction_by_id_digest(&txid, Some("snap-42"))
                    .await
                    .unwrap(),
                response
            );
            assert_eq!(
                client
                    .transaction_by_hash(hash_hex, Some("snap-42"))
                    .await
                    .unwrap(),
                response
            );
            assert_eq!(
                client
                    .transaction_by_hash_digest(&txhash, Some("snap-42"))
                    .await
                    .unwrap(),
                response
            );
            for bad in [
                client.transaction_by_id(hash_hex, Some("snap-42")).await,
                client.transaction_by_id(opposite_id, Some("snap-42")).await,
                client.transaction_by_hash(id_hex, Some("snap-42")).await,
                client
                    .transaction_by_hash(opposite_hash, Some("snap-42"))
                    .await,
            ] {
                assert!(matches!(bad, Err(ChronikError::InvalidTransactionResponse)));
            }
        }
    }

    #[tokio::test]
    async fn native_wire_rejects_mismatched_chunk_metadata() {
        let digest = std::array::from_fn(|index| index as u8);
        let matching = LotusTxWireResponse {
            snapshot_token: "snap-42".into(),
            txid: digest.to_vec(),
            txhash: vec![2; 32],
            total_bytes: 8,
            offset: 3,
            wire_bytes: vec![0xab, 0xcd],
            next_offset: Some(5),
            ..Default::default()
        };
        for (use_default, order) in [
            (true, NodeHashTextOrder::Reversed),
            (false, NodeHashTextOrder::Digest),
        ] {
            let id = order.format(&digest);
            let mut accepted = Vec::new();
            for (label, response) in [
                ("matching chunk", matching.clone()),
                (
                    "reversed ID",
                    LotusTxWireResponse {
                        txid: digest.iter().rev().copied().collect(),
                        ..matching.clone()
                    },
                ),
                (
                    "missing full hash",
                    LotusTxWireResponse {
                        txhash: vec![],
                        ..matching.clone()
                    },
                ),
                (
                    "different snapshot",
                    LotusTxWireResponse {
                        snapshot_token: "other-snapshot".into(),
                        ..matching.clone()
                    },
                ),
                (
                    "shifted chunk",
                    LotusTxWireResponse {
                        offset: 4,
                        next_offset: Some(6),
                        ..matching.clone()
                    },
                ),
                (
                    "short chunk",
                    LotusTxWireResponse {
                        wire_bytes: vec![0xab],
                        next_offset: Some(4),
                        ..matching.clone()
                    },
                ),
                (
                    "oversized chunk",
                    LotusTxWireResponse {
                        wire_bytes: vec![0xab, 0xcd, 0xef],
                        next_offset: Some(6),
                        ..matching.clone()
                    },
                ),
                (
                    "past declared end",
                    LotusTxWireResponse {
                        total_bytes: 2,
                        ..matching.clone()
                    },
                ),
                (
                    "jumped continuation",
                    LotusTxWireResponse {
                        next_offset: Some(6),
                        ..matching.clone()
                    },
                ),
                (
                    "premature end",
                    LotusTxWireResponse {
                        next_offset: None,
                        ..matching.clone()
                    },
                ),
                (
                    "continuation at end",
                    LotusTxWireResponse {
                        total_bytes: 5,
                        ..matching.clone()
                    },
                ),
            ] {
                let expected = format!(
                    "GET /explorer/transactions/by-id/{id}/wire?snapshot_token=snap-42&offset=3&length=2 HTTP/1.1"
                );
                let body = response.encode_to_vec();
                let url = spawn_mock_server(move |req| {
                    assert_eq!(req.first_line, expected);
                    (200, body.clone())
                })
                .await;
                let client = if use_default {
                    ChronikClient::new(url)
                } else {
                    ChronikClient::new(url).with_core_hash_text_order(order)
                };
                let result = client
                    .transaction_wire_by_digest(&digest, Some(3), Some(2), Some("snap-42"))
                    .await;
                if label == "matching chunk" {
                    assert_eq!(result.unwrap(), response);
                } else if !matches!(result, Err(ChronikError::InvalidTransactionWireResponse)) {
                    accepted.push(label);
                }
            }
            assert!(
                accepted.is_empty(),
                "invalid wire replies accepted for {order:?}: {accepted:?}"
            );
        }
    }

    #[tokio::test]
    async fn native_wire_accepts_default_chunks_and_empty_eof() {
        let digest = std::array::from_fn(|index| (index + 1) as u8);
        let id = NODE_HASH_TEXT_ORDER.format(&digest);
        let total = 32_769;
        for (offset, query, bytes, next_offset) in [
            (None, "", vec![0; 32_768], Some(32_768)),
            (
                Some(32_768),
                "?snapshot_token=snap-42&offset=32768",
                vec![0x12],
                None,
            ),
            (
                Some(total),
                "?snapshot_token=snap-42&offset=32769",
                vec![],
                None,
            ),
        ] {
            let expected = format!("GET /explorer/transactions/by-id/{id}/wire{query} HTTP/1.1");
            let response = LotusTxWireResponse {
                snapshot_token: "snap-42".into(),
                txid: digest.to_vec(),
                txhash: vec![2; 32],
                total_bytes: total,
                offset: offset.unwrap_or(0),
                wire_bytes: bytes,
                next_offset,
                ..Default::default()
            };
            let body = response.encode_to_vec();
            let url = spawn_mock_server(move |req| {
                assert_eq!(req.first_line, expected);
                (200, body.clone())
            })
            .await;
            let result = ChronikClient::new(url)
                .transaction_wire(&id, offset, None, offset.map(|_| "snap-42"))
                .await;
            assert_eq!(result.unwrap(), response);
        }
    }

    #[tokio::test]
    async fn native_wire_rejects_impossible_eof_replies() {
        let digest = std::array::from_fn(|index| (index + 1) as u8);
        let id = NODE_HASH_TEXT_ORDER.format(&digest);
        for (offset, length, token) in [
            (8, 0, Some("snap-42")),
            (8, 32_769, Some("snap-42")),
            (u64::MAX, 1, Some("snap-42")),
            (8, 1, None),
            (0, 1, None),
        ] {
            let pin = token.map_or("", |_| "snapshot_token=snap-42&");
            let expected = format!(
                "GET /explorer/transactions/by-id/{id}/wire?{pin}offset={offset}&length={length} HTTP/1.1"
            );
            let body = LotusTxWireResponse {
                snapshot_token: "snap-42".into(),
                txid: digest.to_vec(),
                txhash: vec![2; 32],
                offset,
                total_bytes: offset,
                ..Default::default()
            }
            .encode_to_vec();
            let url = spawn_mock_server(move |req| {
                assert_eq!(req.first_line, expected);
                (200, body.clone())
            })
            .await;
            assert!(matches!(
                ChronikClient::new(url)
                    .transaction_wire(&id, Some(offset), Some(length), token)
                    .await,
                Err(ChronikError::InvalidTransactionWireResponse)
            ));
        }
    }

    #[tokio::test]
    async fn native_wire_preserves_http_range_error() {
        let digest = std::array::from_fn(|index| (index + 1) as u8);
        let id = NODE_HASH_TEXT_ORDER.format(&digest);
        let expected = format!(
            "GET /explorer/transactions/by-id/{id}/wire?snapshot_token=snap-42&offset=9&length=2 HTTP/1.1"
        );
        let body = LotusError {
            code: "invalid_range".into(),
            message: "range past end".into(),
            ..Default::default()
        }
        .encode_to_vec();
        let url = spawn_mock_server(move |req| {
            assert_eq!(req.first_line, expected);
            (416, body.clone())
        })
        .await;
        let result = ChronikClient::new(url)
            .transaction_wire(&id, Some(9), Some(2), Some("snap-42"))
            .await;
        assert!(matches!(
            result,
            Err(ChronikError::HttpStatus { status: 416, code: Some(code), message })
                if code == "invalid_range" && message == "range past end"
        ));
    }

    #[tokio::test]
    async fn explorer_asset_and_tx_subroutes_honor_hash_text_order_in_both_modes() {
        let txid: Hash32 = std::array::from_fn(|index| (0x10 + index) as u8);
        let token_id: Hash32 = std::array::from_fn(|index| (0x50 + index) as u8);
        for (use_default, order) in [
            (true, NodeHashTextOrder::Reversed),
            (false, NodeHashTextOrder::Digest),
        ] {
            let tx_hex = order.format(&txid);
            let token_hex = order.format(&token_id);
            let inputs_path = format!("GET /explorer/transactions/by-id/{tx_hex}/inputs HTTP/1.1");
            let outputs_path =
                format!("GET /explorer/transactions/by-id/{tx_hex}/outputs HTTP/1.1");
            let witnesses_path =
                format!("GET /explorer/transactions/by-id/{tx_hex}/witnesses HTTP/1.1");
            let asset_path =
                format!("GET /explorer/assets/{token_hex}?snapshot_token=snap-1 HTTP/1.1");
            let events_path = format!("GET /explorer/assets/{token_hex}/events HTTP/1.1");
            let asset_outputs_path = format!("GET /explorer/assets/{token_hex}/outputs HTTP/1.1");

            let url = spawn_mock_server(move |req| match req.first_line.as_str() {
                path if path == inputs_path => (
                    200,
                    LotusTxInputsResponse {
                        items: vec![LotusTxInputRecord {
                            prev_txid: txid.to_vec(),
                            ..Default::default()
                        }],
                        ..Default::default()
                    }
                    .encode_to_vec(),
                ),
                path if path == outputs_path => (
                    200,
                    LotusTxOutputsResponse {
                        items: vec![LotusOutputRecord {
                            txid: txid.to_vec(),
                            value: 1000,
                            ..Default::default()
                        }],
                        ..Default::default()
                    }
                    .encode_to_vec(),
                ),
                path if path == witnesses_path => {
                    (200, LotusTxWitnessesResponse::default().encode_to_vec())
                }
                path if path == asset_path => (
                    200,
                    LotusAssetResponse {
                        asset: Some(LotusAssetSummary {
                            token_id: token_id.to_vec(),
                            ..Default::default()
                        }),
                        ..Default::default()
                    }
                    .encode_to_vec(),
                ),
                path if path == events_path => (
                    200,
                    LotusAssetEventsResponse {
                        items: vec![LotusAssetEvent {
                            token_id: token_id.to_vec(),
                            ..Default::default()
                        }],
                        ..Default::default()
                    }
                    .encode_to_vec(),
                ),
                path if path == asset_outputs_path => (
                    200,
                    LotusAssetOutputsResponse {
                        items: vec![LotusOutputRecord {
                            txid: txid.to_vec(),
                            has_token: true,
                            token_id: token_id.to_vec(),
                            value: 500,
                            ..Default::default()
                        }],
                        ..Default::default()
                    }
                    .encode_to_vec(),
                ),
                path => panic!("unexpected route for {order:?}: {path}"),
            })
            .await;

            let client = if use_default {
                ChronikClient::new(url)
            } else {
                ChronikClient::new(url).with_core_hash_text_order(order)
            };
            let inputs = client
                .transaction_inputs_by_digest(&txid, QueryOptions::default())
                .await
                .unwrap();
            assert_eq!(inputs.items[0].prev_txid, txid);
            let outputs = client
                .transaction_outputs_by_digest(&txid, QueryOptions::default())
                .await
                .unwrap();
            assert_eq!(outputs.items[0].txid, txid);
            client
                .transaction_witnesses_by_digest(&txid, QueryOptions::default())
                .await
                .unwrap();
            let asset = client
                .asset_by_digest(&token_id, Some("snap-1"))
                .await
                .unwrap();
            assert_eq!(asset.asset.unwrap().token_id, token_id);
            let events = client
                .asset_events_by_digest(&token_id, QueryOptions::default())
                .await
                .unwrap();
            assert_eq!(events.items[0].token_id, token_id);
            let asset_outputs = client
                .asset_outputs_by_digest(&token_id, QueryOptions::default())
                .await
                .unwrap();
            assert_eq!(asset_outputs.items[0].token_id, token_id);
        }
    }

    #[tokio::test]
    async fn status_quote_prices_a_removal_at_the_shared_floor() {
        let vectors: serde_json::Value = serde_json::from_str(include_str!(
            "../../../../../tools/lotus-v2-reference/vectors/fee_vectors.json"
        ))
        .unwrap();
        assert_eq!(vectors["schema"], "lotus/fee-vectors/11");
        let row = vectors["fee_rule_vectors"]
            .as_array()
            .unwrap()
            .iter()
            .find(|row| {
                row["rate_vector"] == "mainnet-block-1"
                    && row["coins_removed"].as_u64().unwrap() > 0
                    && row["floor_fee_atoms"] == row["fee_atoms"]
                    && row["fee_atoms"] != "0"
            })
            .unwrap();
        let decimal = |key: &str| row[key].as_str().unwrap().parse::<u64>().unwrap();
        let count = |key: &str| u16::try_from(row[key].as_u64().unwrap()).unwrap();
        let binding = LotusBinding {
            chain_id: vec![0x01; 32],
            genesis: vec![0x02; 32],
            profile_id: vec![0x03; 32],
        };
        let status = LotusStatusResponse {
            binding: Some(binding.clone()),
            authoritative_anchor: Some(LotusAnchor {
                block_id: vec![0x03; 32],
                height: 1,
            }),
            fee_rate: Some(proto::LotusFeeRate {
                atoms_per_kcu: decimal("rate_per_kcu"),
                height: 1,
                floor_atoms_per_kcu: decimal("floor_rate_per_kcu"),
                block_id: vec![0x03; 32],
            }),
            dust_limit_atoms: Some(decimal("dust_limit_atoms")),
            ..Default::default()
        };
        let body = status.encode_to_vec();
        let url = spawn_mock_server(move |req| {
            assert_eq!(req.first_line, "GET /status HTTP/1.1");
            (200, body.clone())
        })
        .await;
        let mut decoded = ChronikClient::new(url).status().await.unwrap();
        let quote = decoded.fee_quote_for(&binding).unwrap();
        assert_eq!(quote.tip_height, 1);
        assert_eq!(quote.tip_block_id, [0x03; 32]);
        assert_eq!(
            quote.rates.relay_fee(
                decimal("transaction_cost_cu"),
                count("token_outputs"),
                count("coins_spent"),
                count("coins_created"),
            ),
            u128::from(decimal("fee_atoms")),
        );

        let mut different = binding.clone();
        different.chain_id[0] ^= 1;
        assert!(decoded.fee_quote_for(&different).is_none());
        different = binding.clone();
        different.genesis[0] ^= 1;
        assert!(decoded.fee_quote_for(&different).is_none());
        different = binding.clone();
        different.profile_id[0] ^= 1;
        assert!(decoded.fee_quote_for(&different).is_none());
        different.genesis.truncate(31);
        decoded.binding = Some(different.clone());
        assert!(decoded.fee_quote_for(&different).is_none());
        decoded.binding = None;
        assert!(decoded.fee_quote_for(&binding).is_none());
        decoded.binding = status.binding;

        decoded
            .authoritative_anchor
            .as_mut()
            .unwrap()
            .block_id
            .truncate(31);
        assert!(decoded.fee_quote().is_none());
        decoded.authoritative_anchor = status.authoritative_anchor.clone();
        decoded.authoritative_anchor.as_mut().unwrap().height += 1;
        assert!(decoded.fee_quote().is_none());
        decoded.authoritative_anchor = status.authoritative_anchor;
        decoded.fee_rate.as_mut().unwrap().block_id[0] ^= 1;
        assert!(decoded.fee_quote().is_none());
        decoded.fee_rate.as_mut().unwrap().block_id.clear();
        assert!(decoded.fee_quote().is_none());
        decoded.fee_rate = status.fee_rate.clone();
        decoded.fee_rate.as_mut().unwrap().floor_atoms_per_kcu = 0;
        assert!(decoded.fee_quote().is_none());
        decoded.fee_rate = status.fee_rate;
        decoded.dust_limit_atoms = None;
        assert!(decoded.fee_quote().is_none());
        decoded.dust_limit_atoms = status.dust_limit_atoms;
        decoded.fee_rate = None;
        assert!(decoded.fee_quote().is_none());
    }

    #[tokio::test]
    async fn bare_root_protobuf_routes_and_error_mapping() {
        let base_url = spawn_mock_server(|req| {
            let lower_headers = req.headers.to_ascii_lowercase();
            assert!(
                lower_headers.contains("accept: application/x-protobuf"),
                "expected protobuf Accept header, got: {}",
                req.headers
            );
            if req.first_line.starts_with("GET /status ") {
                let msg = LotusStatusResponse {
                    ready: true,
                    reason: "ready".into(),
                    service_epoch: vec![0xaa; 16],
                    generation: Some(42),
                    binding: Some(LotusBinding {
                        chain_id: vec![0x96; 32],
                        genesis: vec![0x01; 32],
                        profile_id: vec![0x02; 32],
                    }),
                    coverage: Some(sample_coverage()),
                    ..Default::default()
                };
                return (200, msg.encode_to_vec());
            }
            if req
                .first_line
                .starts_with("GET /explorer/blocks/by-height/100?snapshot_token=snap-42 ")
            {
                let msg = LotusBlockResponse {
                    snapshot_token: "snap-42".into(),
                    snapshot: Some(sample_snapshot()),
                    coverage: Some(sample_coverage()),
                    block: Some(LotusBlockDetail {
                        summary: Some(LotusBlockSummary {
                            block_id: vec![0x03; 32],
                            height: 100,
                            status: "confirmed".into(),
                            ..Default::default()
                        }),
                        ..Default::default()
                    }),
                };
                return (200, msg.encode_to_vec());
            }
            if req
                .first_line
                .starts_with("POST /branches/outputs?snapshot_token=snap-42 ")
            {
                assert!(lower_headers.contains("content-type: application/x-protobuf"));
                let decoded = BranchQueryRequest::decode(req.body.as_slice()).unwrap();
                assert_eq!(decoded.any_branch, vec![vec![0xaa; 32]]);
                assert_eq!(decoded.page_size, Some(25));
                assert_eq!(decoded.include_burn, Some(true));
                let msg = BranchQueryResponse {
                    snapshot_token: "snap-42".into(),
                    snapshot: Some(sample_snapshot()),
                    coverage: Some(sample_coverage()),
                    items: vec![],
                    next_cursor: String::new(),
                    exhausted: true,
                    posting_reads: 1,
                    work: 1,
                    unconfirmed_items: vec![],
                };
                return (200, msg.encode_to_vec());
            }
            if req.first_line.starts_with("POST /branches/utxos ") {
                let decoded = BranchQueryRequest::decode(req.body.as_slice()).unwrap();
                assert_eq!(decoded.any_branch, vec![vec![0xbb; 32]]);
                let msg = BranchQueryResponse {
                    snapshot_token: "snap-42".into(),
                    snapshot: Some(sample_snapshot()),
                    coverage: Some(sample_coverage()),
                    items: vec![BranchMatch {
                        record: Some(LotusOutputRecord {
                            txid: vec![0x11; 32],
                            out_idx: 2,
                            value: 5_000_000,
                            branches: vec![vec![0xbb; 32]],
                            ..Default::default()
                        }),
                        matching_positions: vec![0],
                    }],
                    next_cursor: String::new(),
                    exhausted: true,
                    posting_reads: 1,
                    work: 1,
                    unconfirmed_items: vec![],
                };
                return (200, msg.encode_to_vec());
            }
            if req
                .first_line
                .starts_with("GET /explorer/transactions/by-id/abcd/outputs?snapshot_token=snap-42&page_size=10&cursor=c1 ")
            {
                let msg = LotusTxOutputsResponse {
                    snapshot_token: "snap-42".into(),
                    snapshot: Some(sample_snapshot()),
                    coverage: Some(sample_coverage()),
                    items: vec![],
                    exhausted: true,
                    ..Default::default()
                };
                return (200, msg.encode_to_vec());
            }
            if req.first_line.starts_with("GET /blockchain-info ") {
                let msg = BlockchainInfo {
                    tip_hash: vec![0x03; 32],
                    tip_height: 100,
                };
                return (200, msg.encode_to_vec());
            }
            if req.first_line.contains("snapshot_token=stale-1") {
                let err = LotusError {
                    code: "stale_snapshot".into(),
                    message: "tip changed".into(),
                    ..Default::default()
                };
                return (409, err.encode_to_vec());
            }
            if req.first_line.starts_with("GET /outputs/missing/0 ") {
                let err = LotusError {
                    code: "not_in_covered_chain".into(),
                    message: "output missing".into(),
                    ..Default::default()
                };
                return (404, err.encode_to_vec());
            }
            if req
                .first_line
                .starts_with("GET /explorer/transactions/by-id/reorging ")
            {
                let err = LotusError {
                    code: "index_unavailable".into(),
                    message: "reorg in progress".into(),
                    ..Default::default()
                };
                return (503, err.encode_to_vec());
            }
            (
                404,
                LotusError {
                    code: "not_found".into(),
                    message: format!("unhandled: {}", req.first_line),
                    ..Default::default()
                }
                .encode_to_vec(),
            )
        })
        .await;

        let client = ChronikClient::new(format!("{base_url}/"));
        assert_eq!(client.base_url(), base_url);

        let st = client.status().await.unwrap();
        assert!(st.ready);
        assert_eq!(st.generation, Some(42));

        let blk = client.block_by_height(100, Some("snap-42")).await.unwrap();
        assert_eq!(blk.snapshot_token, "snap-42");
        assert_eq!(blk.block.unwrap().summary.unwrap().height, 100);

        let branch = client
            .branch_outputs(
                &BranchQueryRequest {
                    any_branch: vec![vec![0xaa; 32]],
                    page_size: Some(25),
                    include_burn: Some(true),
                    ..Default::default()
                },
                Some("snap-42"),
            )
            .await
            .unwrap();
        assert!(branch.exhausted);
        assert!(branch.items.is_empty());

        let utxos = client
            .branch_utxos(
                &BranchQueryRequest {
                    any_branch: vec![vec![0xbb; 32]],
                    ..Default::default()
                },
                None,
            )
            .await
            .unwrap();
        assert_eq!(utxos.items.len(), 1);
        assert_eq!(utxos.items[0].record.as_ref().unwrap().value, 5_000_000);

        let tx_outs = client
            .transaction_outputs(
                "abcd",
                QueryOptions {
                    snapshot_token: Some("snap-42"),
                    page_size: Some(10),
                    cursor: Some("c1"),
                },
            )
            .await
            .unwrap();
        assert!(tx_outs.exhausted);

        let info = client.blockchain_info().await.unwrap();
        assert_eq!(info.tip_height, 100);

        // 409 StaleSnapshot
        let err_409 = client
            .block_by_id("abc", Some("stale-1"))
            .await
            .unwrap_err();
        assert!(matches!(
            err_409,
            ChronikError::StaleSnapshot { code: Some(ref c), .. } if c == "stale_snapshot"
        ));

        // 404 NotFound
        let err_404 = client
            .output_by_outpoint("missing", 0, None)
            .await
            .unwrap_err();
        assert!(matches!(
            err_404,
            ChronikError::NotFound { code: Some(ref c), .. } if c == "not_in_covered_chain"
        ));

        // 503 Unavailable
        let err_503 = client
            .transaction_by_id("reorging", None)
            .await
            .unwrap_err();
        assert!(matches!(
            err_503,
            ChronikError::Unavailable { code: Some(ref c), .. } if c == "index_unavailable"
        ));
    }
}
