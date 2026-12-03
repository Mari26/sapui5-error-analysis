sap.ui.define([
    "project1/controller/BaseController",
    "sap/ui/model/json/JSONModel",
    "sap/ui/model/Filter",
    "sap/ui/model/FilterOperator",
    "sap/ui/model/FilterType",
    "sap/m/MessageToast",
    "sap/m/MessageBox",
    "sap/base/Log",
    "project1/model/formatter"
], function (
    BaseController,
    JSONModel,
    Filter,
    FilterOperator,
    FilterType,
    MessageToast,
    MessageBox,
    Log,
    formatter
) {
    "use strict";

    const CONSTANTS = Object.freeze({
        CONTROLLER_NAME: "project1.controller.Worklist",
        VIEW_MODEL: "worklistView",
        PRODUCTS_COUNT_PATH: "/Products/$count",
        ORDER_INCREMENT: 5,
        STOCK_LIMITS: Object.freeze({
            OUT_OF_STOCK: 0,
            SHORTAGE_MIN: 1,
            SHORTAGE_MAX: 10
        }),
        PROPERTIES: Object.freeze({
            PRODUCT_NAME: "ProductName",
            UNITS_IN_STOCK: "UnitsInStock"
        })
    });

    return BaseController.extend(CONSTANTS.CONTROLLER_NAME, {

        formatter: formatter,

        onInit: function () {
            const oTable = this.byId("table");
            const iOriginalBusyDelay = oTable ? oTable.getBusyIndicatorDelay() : 0;
            const oResourceBundle = this.getResourceBundle();
            const sSafeShareUrl = window.location.origin + window.location.pathname + window.location.hash;

            this._oTable = oTable;

            const oViewModel = new JSONModel({
                worklistTableTitle: oResourceBundle.getText("worklistTableTitle"),
                shareOnJamTitle: oResourceBundle.getText("worklistTitle"),
                shareSendEmailSubject: oResourceBundle.getText("shareSendEmailWorklistSubject"),
                shareSendEmailMessage: oResourceBundle.getText("shareSendEmailWorklistMessage", [sSafeShareUrl]),
                tableNoDataText: oResourceBundle.getText("tableNoDataText"),
                tableBusyDelay: 0,
                selectedItemsCount: 0,
                busy: false,
                inStock: 0,
                shortage: 0,
                outOfStock: 0,
                countAll: 0
            });
            this.setModel(oViewModel, CONSTANTS.VIEW_MODEL);

            const { OUT_OF_STOCK, SHORTAGE_MIN, SHORTAGE_MAX } = CONSTANTS.STOCK_LIMITS;
            const sStockProp = CONSTANTS.PROPERTIES.UNITS_IN_STOCK;

            this._mFilters = Object.assign(Object.create(null), {
                inStock: [new Filter(sStockProp, FilterOperator.GT, SHORTAGE_MAX)],
                outOfStock: [new Filter(sStockProp, FilterOperator.LE, OUT_OF_STOCK)],
                shortage: [new Filter(sStockProp, FilterOperator.BT, SHORTAGE_MIN, SHORTAGE_MAX)],
                all: []
            });

            if (oTable) {
                oTable.attachEventOnce("updateFinished", () => {
                    if (this._isViewDestroyed()) {
                        return;
                    }
                    oViewModel.setProperty("/tableBusyDelay", iOriginalBusyDelay);
                    this._updateTabCounters();
                });
            }
        },

        onExit: function () {
            this._oTable = null;
        },

        /* event handlers */

        onUpdateFinished: function (oEvent) {
            if (this._isViewDestroyed()) {
                return;
            }

            const oTable = oEvent.getSource();
            const oBinding = oTable && oTable.getBinding("items");
            const oViewModel = this.getModel(CONSTANTS.VIEW_MODEL);
            const oResourceBundle = this.getResourceBundle();
            const iTotalItems = oEvent.getParameter("total");
            const bIsLengthFinal = oBinding && oBinding.isLengthFinal();

            const sTitle = iTotalItems && bIsLengthFinal
                ? oResourceBundle.getText("worklistTableTitleCount", [iTotalItems])
                : oResourceBundle.getText("worklistTableTitle");

            if (oViewModel) {
                oViewModel.setProperty("/worklistTableTitle", sTitle);
            }
            this._syncSelectionCount();
        },

        onSelectionChange: function () {
            this._syncSelectionCount();
        },

        onSearch: function (oEvent) {
            if (oEvent.getParameter("refreshButtonPressed")) {
                this.onRefresh();
                return;
            }

            const sQuery = (oEvent.getParameter("query") || "").trim();
            const aTableSearchState = sQuery.length > 0
                ? [new Filter({
                    path: CONSTANTS.PROPERTIES.PRODUCT_NAME,
                    operator: FilterOperator.Contains,
                    value1: sQuery,
                    caseSensitive: false
                })]
                : [];

            this._applySearch(aTableSearchState);
        },

        onRefresh: function () {
            const oBinding = this._oTable && this._oTable.getBinding("items");
            if (oBinding) {
                oBinding.refresh();
                this._updateTabCounters();
            }
        },

        onQuickFilter: function (oEvent) {
            const oBinding = this._oTable && this._oTable.getBinding("items");
            if (!oBinding) {
                return;
            }

            const sKey = oEvent.getParameter("selectedKey");
            const aFilters = Object.prototype.hasOwnProperty.call(this._mFilters, sKey)
                ? this._mFilters[sKey]
                : [];

            // Control-level filter combines with Application-level search filter via AND
            oBinding.filter(aFilters, FilterType.Control);
        },

        onUnlistObjects: function () {
            const aSelectedProducts = this._getSelectedProducts();
            if (!aSelectedProducts) {
                return;
            }

            const oResourceBundle = this.getResourceBundle();

            MessageBox.confirm(oResourceBundle.getText("ConfirmDeleteProductsMsg", [aSelectedProducts.length]), {
                title: oResourceBundle.getText("ConfirmDeleteTitle"),
                actions: [MessageBox.Action.DELETE, MessageBox.Action.CANCEL],
                emphasizedAction: MessageBox.Action.DELETE,
                onClose: (sAction) => {
                    if (sAction !== MessageBox.Action.DELETE || this._isViewDestroyed()) {
                        return;
                    }

                    this._executeBulkAction(
                        aSelectedProducts,
                        (oModel, oContext, mHandlers) => {
                            oModel.remove(oContext.getPath(), mHandlers);
                        },
                        "StockRemovedSuccessMsg"
                    );
                }
            });
        },

        onUpdateStockObjects: function () {
            const aSelectedProducts = this._getSelectedProducts();
            if (!aSelectedProducts) {
                return;
            }

            const sStockProp = CONSTANTS.PROPERTIES.UNITS_IN_STOCK;

            this._executeBulkAction(
                aSelectedProducts,
                (oModel, oContext, mHandlers) => {
                    const nCurrentStock = Number(oContext.getProperty(sStockProp));
                    const iSafeCurrentStock = Number.isFinite(nCurrentStock) ? nCurrentStock : 0;
                    const oPayload = {
                        [sStockProp]: iSafeCurrentStock + CONSTANTS.ORDER_INCREMENT
                    };

                    oModel.update(oContext.getPath(), oPayload, mHandlers);
                },
                "StockUpdatedSuccessMsg"
            );
        },

        /* internal methods */

        _isViewDestroyed: function () {
            const oView = this.getView();
            return !oView || oView.isDestroyed() || !this._oTable || this._oTable.isDestroyed();
        },

        _formatErrorDetails: function (oError) {
            if (!oError) {
                return "Unknown error";
            }
            return oError.message ? oError.message : String(oError);
        },

        _getSelectedProducts: function () {
            const aSelectedProducts = this._oTable ? this._oTable.getSelectedItems() : [];

            if (!aSelectedProducts.length) {
                this._showErrorMessage(this.getResourceBundle().getText("TableNoProductsSelected"));
                return null;
            }

            return aSelectedProducts;
        },

        _executeBulkAction: function (aSelectedProducts, fnRequest, sSuccessMessageKey) {
            const oModel = this.getModel();
            const oViewModel = this.getModel(CONSTANTS.VIEW_MODEL);
            const iTotal = aSelectedProducts.length;

            if (!oModel || !iTotal || this._isViewDestroyed()) {
                return;
            }

            if (oViewModel && oViewModel.getProperty("/busy")) {
                return;
            }

            const oResourceBundle = this.getResourceBundle();
            let iCompleted = 0;
            let iFailed = 0;

            this._oTable.setBusy(true);
            if (oViewModel) {
                oViewModel.setProperty("/busy", true);
            }

            const fnOnSettled = (bSuccess) => {
                iCompleted += 1;
                if (!bSuccess) {
                    iFailed += 1;
                }

                if (iCompleted === iTotal) {
                    if (this._isViewDestroyed()) {
                        return;
                    }

                    this._oTable.setBusy(false);
                    if (oViewModel) {
                        oViewModel.setProperty("/busy", false);
                    }
                    this._oTable.removeSelections(true);
                    this._syncSelectionCount();
                    this._updateTabCounters();

                    if (iFailed > 0) {
                        this._showErrorMessage(
                            oResourceBundle.getText("BulkActionErrorMsg", [iFailed, iTotal])
                        );
                    } else {
                        MessageToast.show(oResourceBundle.getText(sSuccessMessageKey, [iTotal]));
                    }
                }
            };
            
            aSelectedProducts.forEach((oItem) => {
                const oContext = oItem.getBindingContext();
                if (!oContext) {
                    fnOnSettled(false);
                    return;
                }

                const sPath = oContext.getPath();

                try {
                    fnRequest(oModel, oContext, {
                        success: () => fnOnSettled(true),
                        error: (oError) => {
                            Log.error(
                                `Bulk action request failed for ${sPath}`,
                                this._formatErrorDetails(oError),
                                CONSTANTS.CONTROLLER_NAME
                            );
                            fnOnSettled(false);
                        }
                    });
                } catch (oError) {
                    Log.error(
                        `Synchronous error during bulk action for ${sPath}`,
                        this._formatErrorDetails(oError),
                        CONSTANTS.CONTROLLER_NAME
                    );
                    fnOnSettled(false);
                }
            });
        },

        _updateTabCounters: function () {
            if (this._isViewDestroyed()) {
                return;
            }

            const oViewModel = this.getModel(CONSTANTS.VIEW_MODEL);
            const oModel = this.getModel();

            if (!oModel || !oViewModel) {
                return;
            }

            const aCounterConfigs = [
                { path: "/countAll" },
                { path: "/inStock", filters: this._mFilters.inStock },
                { path: "/outOfStock", filters: this._mFilters.outOfStock },
                { path: "/shortage", filters: this._mFilters.shortage }
            ];

            aCounterConfigs.forEach((oCfg) => {
                oModel.read(CONSTANTS.PRODUCTS_COUNT_PATH, {
                    filters: oCfg.filters,
                    success: (oData) => {
                        if (!this._isViewDestroyed()) {
                            const iCount = Number.parseInt(oData, 10);
                            oViewModel.setProperty(oCfg.path, Number.isNaN(iCount) ? 0 : iCount);
                        }
                    },
                    error: (oError) => {
                        Log.error(
                            `Failed to read product counter for ${oCfg.path}`,
                            this._formatErrorDetails(oError),
                            CONSTANTS.CONTROLLER_NAME
                        );
                    }
                });
            });
        },

        _syncSelectionCount: function () {
            if (this._isViewDestroyed()) {
                return;
            }

            const oViewModel = this.getModel(CONSTANTS.VIEW_MODEL);
            if (!oViewModel) {
                return;
            }

            const iSelectedCount = this._oTable.getSelectedItems().length;
            oViewModel.setProperty("/selectedItemsCount", iSelectedCount);
        },

        _applySearch: function (aTableSearchState) {
            const oBinding = this._oTable && this._oTable.getBinding("items");
            if (!oBinding) {
                return;
            }

            const oViewModel = this.getModel(CONSTANTS.VIEW_MODEL);
            const oResourceBundle = this.getResourceBundle();

            oBinding.filter(aTableSearchState, FilterType.Application);

            if (oViewModel) {
                const sNoDataKey = aTableSearchState.length !== 0
                    ? "worklistNoDataWithSearchText"
                    : "tableNoDataText";
                oViewModel.setProperty("/tableNoDataText", oResourceBundle.getText(sNoDataKey));
            }
        },

        _showErrorMessage: function (sMsg) {
            MessageBox.error(sMsg);
        }
    });
});