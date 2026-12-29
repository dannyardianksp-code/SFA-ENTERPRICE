const Customer = require('./customer.model')
const CustomerGroup = require('./customerGroup.model')
const Product = require('./product.model')
const GroupProduct = require('./groupProduct.model')
const Visit = require('./visit.model')
const User = require('./user.model')
const VisitPlan = require('./visitPlan.model')
const Area = require('./area.model')
const Channel = require('./channel.model')
const VisitActivity = require('./visitActivity.model')
const Activity = require('./activity.model')
const UserArea = require('./userArea.model')
const Class = require('./class.model')
const UserLocation = require('./userLocation.model')
const PaymentTerms = require('./paymentTerms.model')



// CUSTOMER → GROUP
Customer.belongsTo(CustomerGroup, {
    foreignKey: 'customer_group_id'
})

CustomerGroup.hasMany(Customer, {
    foreignKey: 'customer_group_id'
})

// GROUP → PRODUCT
CustomerGroup.belongsToMany(Product, {
    through: GroupProduct,
    foreignKey: 'customer_group_id'
})

Product.belongsToMany(CustomerGroup, {
    through: GroupProduct,
    foreignKey: 'product_id'
})

Visit.belongsTo(Customer, {
    foreignKey: 'customer_id'
})

Visit.belongsTo(User, {
    foreignKey: 'user_id'
})

VisitPlan.belongsTo(User, {
    foreignKey: 'user_id'
})

VisitPlan.belongsTo(Customer, {
    foreignKey: 'customer_id'
})
VisitPlan.hasOne(Visit, {
    foreignKey: 'visit_plan_id'
})

Visit.belongsTo(VisitPlan, {
    foreignKey: 'visit_plan_id'
})

Area.hasMany(User, {
    foreignKey: 'area_id'
})

User.belongsTo(Area, {
    foreignKey: 'area_id'
})
Area.hasMany(Customer, {

    foreignKey: 'area_id'

})

//Mobile user Area//
User.belongsToMany(
    Area,
    {
        through: UserArea,
        foreignKey: 'user_id',
        as:'AssignedAreas'
    }
)


Area.belongsToMany(
    User,
    {
        through: UserArea,
        foreignKey: 'area_id',
        as:'AssignedUsers'
    }
)



Customer.belongsTo(Area, {

    foreignKey: 'area_id'

})

Channel.hasMany(User, {

    foreignKey: 'channel_id'

})

User.belongsTo(Channel, {

    foreignKey: 'channel_id'

})

Channel.hasMany(Customer, {

    foreignKey: 'channel_id'

})

Customer.belongsTo(Channel, {

    foreignKey: 'channel_id'

})

PaymentTerms.hasMany(Customer, {

    foreignKey: 'payment_term_id'

})

Customer.belongsTo(PaymentTerms, {

    foreignKey: 'payment_term_id'

})

Channel.hasMany(Activity, {

    foreignKey: 'channel_id'

})

Activity.belongsTo(Channel, {

    foreignKey: 'channel_id'

})

User.hasOne(UserLocation, {

    foreignKey: 'user_id'

})

UserLocation.belongsTo(User, {

    foreignKey: 'user_id'

})

// CUSTOMER → CLASS (PASAR/GROSIR/ROMBONG/MODERN MARKET) -- terpisah
// dari Channel (General/Modern Trade) dan CustomerGroup (banner/chain).
// TIDAK dipakai formatCustomerCode, jadi boleh diubah lewat update
// (tidak masuk LOCKED_FIELDS di customer.controller.js).
Class.hasMany(Customer, {

    foreignKey: 'class_id'

})

Customer.belongsTo(Class, {

    foreignKey: 'class_id'

})

// Siapa yang terakhir mengubah customer ini. Alias PascalCase supaya
// bentuk JSON-nya konsisten dengan Area / Channel / CustomerGroup.
Customer.belongsTo(User, {

    foreignKey: 'updated_by',

    as: 'UpdatedBy'

})

// Siapa yang mengajukan / memutuskan NOO ini -- dipakai supaya
// GET /noo dan GET /noo/:id bisa menampilkan nama, bukan cuma id.
Customer.belongsTo(User, {

    foreignKey: 'noo_submitted_by',

    as: 'NooSubmittedBy'

})

Customer.belongsTo(User, {

    foreignKey: 'noo_decided_by',

    as: 'NooDecidedBy'

})

User.hasMany(User, {

    foreignKey: 'supervisor_id',

    as: 'Team'

})

User.belongsTo(User, {

    foreignKey: 'supervisor_id',

    as: 'Supervisor'

})

VisitActivity.belongsTo(Visit, {
    foreignKey: 'visit_id'
})

Visit.hasMany(

    VisitActivity,

    {

        foreignKey: 'visit_id'

    }

)
Visit.belongsTo(

    Customer,

    {

        foreignKey: 'customer_id'

    }

)

Visit.belongsTo(

    User,

    {

        foreignKey: 'user_id'

    }

)

VisitActivity.belongsTo(Activity, { foreignKey: 'activity_id', as: 'Activity' })



Activity.hasMany(VisitActivity, {
    foreignKey: 'activity_id'
})

const ActivityFieldDefinition = require('./activityFieldDefinition.model')

// Field dinamis per activity -- disertakan di include Activity supaya
// konsumen (web/mobile) bisa menerjemahkan field_values (id -> label)
// tanpa request kedua.
Activity.hasMany(ActivityFieldDefinition, {
    foreignKey: 'activity_id',
    as: 'FieldDefinitions',
})

ActivityFieldDefinition.belongsTo(Activity, {
    foreignKey: 'activity_id',
})

const ExcelUpload = require('./excelUpload.model')

// Siapa yang meng-upload file Excel -- alias supaya bentuk JSON-nya
// { Uploader: { id, name } }.
ExcelUpload.belongsTo(User, {
    foreignKey: 'uploaded_by',
    as: 'Uploader',
})


User.belongsToMany(

    Area,

    {

        through: UserArea,

        foreignKey: 'user_id'

    }

)

Area.belongsToMany(

    User,

    {

        through: UserArea,

        foreignKey: 'area_id'

    }

)



